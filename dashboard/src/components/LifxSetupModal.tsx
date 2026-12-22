import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import jsQR from "jsqr";
import {
    ArrowRightLeft,
    BookmarkCheck,
    Camera,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Copy,
    Eye,
    EyeOff,
    Flashlight,
    FlashlightOff,
    FolderPlus,
    ImageUp,
    Laptop,
    Lightbulb,
    QrCode,
    Radar,
    RefreshCw,
    Save,
    ShieldCheck,
    SlidersHorizontal,
    Smartphone,
    Sparkles,
    StopCircle,
    Trash2,
    Wifi,
    X,
    ZoomIn,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type DiscoveredLifxBulb,
    type IntegrationDescriptor,
    type ParsedMatterQr,
    type Resource,
} from "../api/client";
import {
    buildLanClientWifiMap,
    extractUniFiNetworks,
    resolveBulbWifiInfo,
    type UniFiClientWifiMap,
    type UniFiNetworkOption,
} from "../lib/lightNetwork";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button, IosSwitch, ModalDialog } from "./ui";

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

function getLightSerial(r: Resource): string {
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    if (typeof meta.serial === "string" && meta.serial.trim()) {
        return meta.serial.trim().toLowerCase();
    }
    if (typeof meta.lifx_serial === "string" && meta.lifx_serial.trim()) {
        return meta.lifx_serial.trim().toLowerCase();
    }
    const st = typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
    if (typeof st.serial === "string" && st.serial.trim()) {
        return st.serial.trim().toLowerCase();
    }
    if (r.external_id.startsWith("light:")) {
        return r.external_id.slice("light:".length).trim().toLowerCase();
    }
    return "";
}

function getLightIp(r: Resource): string {
    const st = typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
    if (typeof st.ip === "string" && st.ip.trim()) {
        return st.ip.trim();
    }
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    if (typeof meta.ip === "string" && meta.ip.trim()) {
        return meta.ip.trim();
    }
    return typeof meta.lifx_ip === "string" ? meta.lifx_ip.trim() : "";
}

interface UniFiSsidOption {
    name: string;
    isIot: boolean;
    isGuest: boolean;
    security: string;
    clientCount: number;
}

function extractUniFiSsids(resources: Resource[]): UniFiSsidOption[] {
    const seen = new Set<string>();
    const out: UniFiSsidOption[] = [];
    for (const r of resources) {
        const st =
            typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
        if (!Array.isArray(st.wlans)) continue;
        for (const raw of st.wlans) {
            if (!raw || typeof raw !== "object") continue;
            const w = raw as Record<string, unknown>;
            const name = typeof w.name === "string" ? w.name.trim() : "";
            if (!name || seen.has(name.toLowerCase())) continue;
            if (w.enabled === false) continue;
            seen.add(name.toLowerCase());
            const lower = name.toLowerCase();
            out.push({
                name,
                isIot: lower.includes("iot") || lower.includes("smart") || lower.includes("vlan"),
                isGuest: w.is_guest === true || lower.includes("guest"),
                security: typeof w.security === "string" ? w.security : "wpapsk",
                clientCount: typeof w.client_count === "number" ? w.client_count : 0,
            });
        }
    }
    // Put IoT SSIDs first, non-guest next, guest last
    out.sort((a, b) => {
        if (a.isIot !== b.isIot) return a.isIot ? -1 : 1;
        if (a.isGuest !== b.isGuest) return a.isGuest ? 1 : -1;
        return a.name.localeCompare(b.name);
    });
    return out;
}

function buildSoftApPythonOneLiner(ssidInput: string, passInput: string): string {
    const ssid = (ssidInput.trim() || "YOUR_IOT_WIFI").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const pass = (passInput || "YOUR_WIFI_PASSWORD").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const sec = passInput ? 5 : 1;
    return `python3 -c "import socket,ssl,struct; ssid=b'${ssid}'.ljust(32,b'\\x00')[:32]; pw=b'${pass}'.ljust(64,b'\\x00')[:64]; pl=bytes([2])+ssid+pw+bytes([${sec}]); pkt=struct.pack('<HHI8s6sBBQH2s',36+len(pl),0x3400,0x53454e54,b'\\x00'*8,b'\\x00'*6,2,1,0,305,b'\\x00\\x00')+pl; s=socket.create_connection(('172.16.0.1',56700),5); ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE; ss=ctx.wrap_socket(s); ss.sendall(pkt); ss.close(); print('LIFX bulb moved to ${ssid}! Reconnect to home Wi-Fi and tap Rescan in Sentinel.')"`;
}

interface BulbDraft {
    name: string;
    room: string;
    attachScannedQr: boolean;
    saving: boolean;
    saved: boolean;
}

interface WifiMoveResult {
    acknowledged: boolean;
    bulbUnreachable: boolean;
    needsSoftAp: boolean;
    note: string;
    savedSubnets: string[];
}

interface PendingMatterFixture {
    id: string;
    raw_code: string;
    manual_code: string | null;
    vendor_name: string | null;
    fixture_name: string;
    room_name: string;
    target_network_id: string | null;
    target_network_name: string | null;
    saved_at: string;
}

const PENDING_MATTER_PREF_KEY = "pending_matter_fixtures";
const PENDING_MATTER_LS_KEY = "sentinel.pending_matter_fixtures.v1";

function sanitizePendingFixtures(raw: unknown): PendingMatterFixture[] {
    if (!Array.isArray(raw)) return [];
    const out: PendingMatterFixture[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        const rawCode = typeof r.raw_code === "string" ? r.raw_code.trim() : "";
        if (!rawCode) continue;
        out.push({
            id:
                typeof r.id === "string" && r.id.trim()
                    ? r.id.trim()
                    : `mf-${Math.random().toString(36).slice(2, 10)}`,
            raw_code: rawCode,
            manual_code:
                typeof r.manual_code === "string" && r.manual_code.trim() ? r.manual_code.trim() : null,
            vendor_name:
                typeof r.vendor_name === "string" && r.vendor_name.trim() ? r.vendor_name.trim() : null,
            fixture_name: typeof r.fixture_name === "string" ? r.fixture_name.trim() : "",
            room_name: typeof r.room_name === "string" ? r.room_name.trim() : "",
            target_network_id:
                typeof r.target_network_id === "string" && r.target_network_id.trim()
                    ? r.target_network_id.trim()
                    : null,
            target_network_name:
                typeof r.target_network_name === "string" && r.target_network_name.trim()
                    ? r.target_network_name.trim()
                    : null,
            saved_at: typeof r.saved_at === "string" ? r.saved_at : new Date().toISOString(),
        });
    }
    return out;
}

function readLocalPendingFixtures(): PendingMatterFixture[] {
    try {
        const txt = window.localStorage.getItem(PENDING_MATTER_LS_KEY);
        if (!txt) return [];
        return sanitizePendingFixtures(JSON.parse(txt));
    } catch {
        return [];
    }
}

function writeLocalPendingFixtures(items: PendingMatterFixture[]) {
    try {
        window.localStorage.setItem(PENDING_MATTER_LS_KEY, JSON.stringify(items));
    } catch {
        // ignore storage quota errors
    }
}

interface NativeBarcodeDetector {
    detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorCtor {
    new (opts?: { formats?: string[] }): NativeBarcodeDetector;
}

function createNativeQrDetector(): NativeBarcodeDetector | null {
    try {
        const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
        if (!ctor) return null;
        return new ctor({ formats: ["qr_code"] });
    } catch {
        return null;
    }
}

function enhanceContrastInPlace(imageData: ImageData): ImageData {
    const d = imageData.data;
    let minL = 255;
    let maxL = 0;
    for (let i = 0; i < d.length; i += 4) {
        const lum = ((d[i] ?? 0) * 77 + (d[i + 1] ?? 0) * 150 + (d[i + 2] ?? 0) * 29) >> 8;
        if (lum < minL) minL = lum;
        if (lum > maxL) maxL = lum;
    }
    const span = Math.max(1, maxL - minL);
    for (let i = 0; i < d.length; i += 4) {
        const lum = ((d[i] ?? 0) * 77 + (d[i + 1] ?? 0) * 150 + (d[i + 2] ?? 0) * 29) >> 8;
        const stretched = Math.max(0, Math.min(255, Math.round(((lum - minL) * 255) / span)));
        d[i] = stretched;
        d[i + 1] = stretched;
        d[i + 2] = stretched;
    }
    return imageData;
}

function runJsQrRegion(
    source: CanvasImageSource,
    srcX: number,
    srcY: number,
    srcW: number,
    srcH: number,
    maxOutDim: number,
    canvas: HTMLCanvasElement,
    tryContrastStretch = false,
): string | null {
    const scale = Math.min(1, maxOutDim / Math.max(srcW, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    if (canvas.width !== dstW || canvas.height !== dstH) {
        canvas.width = dstW;
        canvas.height = dstH;
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, dstW, dstH);
    const frame = ctx.getImageData(0, 0, dstW, dstH);
    const hit = jsQR(frame.data, dstW, dstH, { inversionAttempts: "attemptBoth" });
    if (hit?.data) return hit.data;
    if (tryContrastStretch) {
        const boosted = enhanceContrastInPlace(frame);
        const hit2 = jsQR(boosted.data, dstW, dstH, { inversionAttempts: "attemptBoth" });
        if (hit2?.data) return hit2.data;
    }
    return null;
}

export function QrCameraScanner({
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
    const detectorRef = useRef<NativeBarcodeDetector | null>(null);
    const scanningFrameRef = useRef(false);

    const [cameraActive, setCameraActive] = useState(false);
    const [cameraError, setCameraError] = useState<string | null>(null);
    const [manualCode, setManualCode] = useState(initialCode);
    const [parsing, setParsing] = useState(false);
    const [parsed, setParsed] = useState<ParsedMatterQr | null>(null);
    const [copied, setCopied] = useState(false);
    const [torchSupported, setTorchSupported] = useState(false);
    const [torchOn, setTorchOn] = useState(false);
    const [zoomed, setZoomed] = useState(false);
    const [zoomMax, setZoomMax] = useState<number | null>(null);
    const zoomedRef = useRef(false);

    useEffect(() => {
        zoomedRef.current = zoomed;
    }, [zoomed]);

    const stopCamera = useCallback(() => {
        if (intervalRef.current !== null) {
            window.clearInterval(intervalRef.current);
            intervalRef.current = null;
        }
        scanningFrameRef.current = false;
        if (streamRef.current) {
            for (const track of streamRef.current.getTracks()) {
                track.stop();
            }
            streamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setTorchOn(false);
        setTorchSupported(false);
        setZoomed(false);
        setZoomMax(null);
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
                hapticTap("success");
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

    const toggleTorch = useCallback(async () => {
        const track = streamRef.current?.getVideoTracks()[0];
        if (!track) return;
        const next = !torchOn;
        try {
            await track.applyConstraints({
                advanced: [{ torch: next } as MediaTrackConstraintSet],
            });
            setTorchOn(next);
        } catch {
            setTorchSupported(false);
        }
    }, [torchOn]);

    const toggleZoom = useCallback(async () => {
        const next = !zoomed;
        setZoomed(next);
        const track = streamRef.current?.getVideoTracks()[0];
        if (!track || zoomMax === null) return;
        const targetZoom = next ? Math.min(2.2, zoomMax) : 1;
        try {
            await track.applyConstraints({
                advanced: [{ zoom: targetZoom } as MediaTrackConstraintSet],
            });
        } catch {
            // visual + canvas crop zoom still applies cleanly
        }
    }, [zoomed, zoomMax]);

    const startCamera = useCallback(async () => {
        setCameraError(null);
        if (!navigator.mediaDevices?.getUserMedia) {
            setCameraError("Live camera requires HTTPS. Use Snap Photo or paste the code below.");
            return;
        }
        try {
            detectorRef.current = createNativeQrDetector();
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: { ideal: "environment" },
                    width: { ideal: 1920 },
                    height: { ideal: 1080 },
                },
                audio: false,
            });
            streamRef.current = stream;
            const track = stream.getVideoTracks()[0];
            if (track && typeof track.getCapabilities === "function") {
                const caps = track.getCapabilities() as MediaTrackCapabilities & {
                    torch?: boolean;
                    zoom?: { min?: number; max?: number };
                    focusMode?: string[];
                };
                setTorchSupported(Boolean(caps.torch));
                if (caps.zoom && typeof caps.zoom.max === "number" && caps.zoom.max > 1.2) {
                    setZoomMax(caps.zoom.max);
                }
                if (Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) {
                    void track
                        .applyConstraints({
                            advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
                        })
                        .catch(() => {});
                }
            }
            setCameraActive(true);

            window.setTimeout(() => {
                const video = videoRef.current;
                if (!video) return;
                video.srcObject = stream;
                void video.play().catch(() => {});

                let tickCount = 0;
                intervalRef.current = window.setInterval(() => {
                    if (scanningFrameRef.current) return;
                    const v = videoRef.current;
                    const c = canvasRef.current;
                    if (!v || !c || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) {
                        return;
                    }
                    scanningFrameRef.current = true;
                    tickCount += 1;
                    void (async () => {
                        try {
                            let found: string | null = null;
                            if (detectorRef.current) {
                                try {
                                    const hits = await detectorRef.current.detect(v);
                                    found = hits.find((h) => h.rawValue)?.rawValue ?? null;
                                } catch {
                                    detectorRef.current = null;
                                }
                            }
                            if (!found) {
                                const vw = v.videoWidth;
                                const vh = v.videoHeight;
                                // Pass 1: native-resolution center macro ROI (crisp for tiny fixture stickers)
                                const cropFrac = zoomedRef.current ? 0.42 : 0.56;
                                const roiSize = Math.max(160, Math.round(Math.min(vw, vh) * cropFrac));
                                const sx = Math.max(0, Math.round((vw - roiSize) / 2));
                                const sy = Math.max(0, Math.round((vh - roiSize) / 2));
                                found = runJsQrRegion(
                                    v,
                                    sx,
                                    sy,
                                    roiSize,
                                    roiSize,
                                    720,
                                    c,
                                    tickCount % 3 === 0,
                                );
                                // Pass 2 (alternating ticks): full frame in case QR is held further back
                                if (!found && tickCount % 2 === 0) {
                                    found = runJsQrRegion(v, 0, 0, vw, vh, 960, c, false);
                                }
                            }
                            if (found) {
                                stopCamera();
                                await parseAndEmit(found);
                            }
                        } finally {
                            scanningFrameRef.current = false;
                        }
                    })();
                }, 140);
            }, 60);
        } catch (err) {
            stopCamera();
            const msg = err instanceof Error ? err.message : "Camera permission denied";
            setCameraError(`${msg}. Try Snap Photo below instead.`);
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
                    let found: string | null = null;
                    const nativeDetector = createNativeQrDetector();
                    if (nativeDetector) {
                        try {
                            const hits = await nativeDetector.detect(img);
                            found = hits.find((h) => h.rawValue)?.rawValue ?? null;
                        } catch {
                            // fall back to multi-pass jsQR
                        }
                    }
                    if (!found) {
                        const canvas = document.createElement("canvas");
                        const iw = img.naturalWidth || img.width;
                        const ih = img.naturalHeight || img.height;
                        const minDim = Math.min(iw, ih);
                        // Multi-pass macro + full-frame + contrast-stretched decode for tiny fixture stickers
                        const passes: Array<[number, number, number, number, number, boolean]> = [
                            [
                                Math.round((iw - minDim * 0.55) / 2),
                                Math.round((ih - minDim * 0.55) / 2),
                                Math.round(minDim * 0.55),
                                Math.round(minDim * 0.55),
                                1200,
                                true,
                            ],
                            [
                                Math.round((iw - minDim * 0.36) / 2),
                                Math.round((ih - minDim * 0.36) / 2),
                                Math.round(minDim * 0.36),
                                Math.round(minDim * 0.36),
                                1000,
                                true,
                            ],
                            [0, 0, iw, ih, 1600, true],
                        ];
                        for (const [sx, sy, sw, sh, maxDim, stretch] of passes) {
                            found = runJsQrRegion(img, sx, sy, sw, sh, maxDim, canvas, stretch);
                            if (found) break;
                        }
                    }
                    if (!found) {
                        setCameraError(
                            "No QR code found in that photo. Try getting closer with good light, or type the 11-digit numeric code below.",
                        );
                        return;
                    }
                    await parseAndEmit(found);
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

            {cameraActive ? (
                <div className="relative overflow-hidden rounded-2xl border border-[var(--accent)]/50 bg-black">
                    <video
                        ref={videoRef}
                        playsInline
                        muted
                        autoPlay
                        className={`aspect-[4/3] w-full object-cover transition-transform duration-150 ${
                            zoomed && zoomMax === null ? "scale-[1.8]" : ""
                        }`}
                    />
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                        <div className="relative h-44 w-44 rounded-2xl border-2 border-[var(--accent)] shadow-[0_0_0_9999px_rgba(0,0,0,0.46)]">
                            <span className="absolute -bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/80 px-2.5 py-0.5 text-[11px] font-medium text-white">
                                Center tiny Matter QR inside box
                            </span>
                        </div>
                    </div>
                    <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
                        <Button
                            size="sm"
                            variant={zoomed ? "primary" : "secondary"}
                            onClick={() => void toggleZoom()}
                            title="Toggle 2× macro zoom for tiny fixture stickers"
                        >
                            <ZoomIn className="h-3.5 w-3.5" /> {zoomed ? "2×" : "1×"}
                        </Button>
                        {torchSupported && (
                            <Button
                                size="sm"
                                variant={torchOn ? "primary" : "secondary"}
                                onClick={() => void toggleTorch()}
                                title="Toggle flashlight"
                            >
                                {torchOn ? (
                                    <Flashlight className="h-3.5 w-3.5" />
                                ) : (
                                    <FlashlightOff className="h-3.5 w-3.5" />
                                )}
                            </Button>
                        )}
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
                        className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/35 px-3 text-xs font-semibold text-[var(--accent)] transition active:scale-[0.98]"
                    >
                        <Camera className="h-4 w-4 shrink-0" />
                        <span>Camera</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 text-xs font-semibold text-[var(--text-primary)] transition active:scale-[0.98]"
                    >
                        <ImageUp className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span>Photo</span>
                    </button>
                </div>
            )}

            <div className="flex gap-2">
                <input
                    value={manualCode}
                    onChange={(e) => setManualCode(e.target.value)}
                    placeholder="MT:... or 11-digit code"
                    className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                />
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={parsing || !manualCode.trim()}
                    onClick={() => void parseAndEmit(manualCode)}
                >
                    {parsing ? "…" : "Decode"}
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
                                    ? `${parsed.vendor_name} Code Ready`
                                    : "Matter Setup Code"}
                            </span>
                        </div>
                        {parsed.formatted_manual_code && (
                            <button
                                type="button"
                                onClick={() => void copySetupCode(parsed.formatted_manual_code ?? parsed.raw)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] font-semibold text-[var(--text-primary)]"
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
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">{parsed.notes}</p>
                </div>
            )}
        </div>
    );
}

function LifxWifiTransferPanel({
    targetBulb,
    allLifxResources,
    unifiSsids,
    unifiNetworks,
    wifiMap,
    onSelectBulbId,
    onMigrated,
}: {
    targetBulb: Resource | null;
    allLifxResources: Resource[];
    unifiSsids: UniFiSsidOption[];
    unifiNetworks: UniFiNetworkOption[];
    wifiMap: UniFiClientWifiMap;
    onSelectBulbId?: (id: string) => void;
    onMigrated: () => void;
}) {
    const qc = useQueryClient();
    const { data: wifiProfile } = useQuery({
        queryKey: ["lifx-wifi-profile"],
        queryFn: api.getLifxWifiProfile,
        staleTime: 30_000,
    });

    const defaultIotNet = useMemo(
        () => unifiNetworks.find((n) => n.isIot) ?? unifiNetworks[0] ?? null,
        [unifiNetworks],
    );
    const [selectedNetIdOverride, setSelectedNetIdOverride] = useState<string | null>(null);
    const selectedNetId = selectedNetIdOverride ?? defaultIotNet?.id ?? "";
    const selectedNet = useMemo(
        () => unifiNetworks.find((n) => n.id === selectedNetId) ?? defaultIotNet,
        [defaultIotNet, selectedNetId, unifiNetworks],
    );
    const [movingVlan, setMovingVlan] = useState(false);
    const [optimisticVlan, setOptimisticVlan] = useState<{
        bulbId: string;
        networkId: string;
        networkName: string;
        vlan: number | null;
        isIot: boolean;
        ip: string;
    } | null>(null);
    const [vlanResult, setVlanResult] = useState<{
        networkName: string;
        vlan: number | null;
        subnet: string;
        bulbIp: string;
        reconnected: boolean;
    } | null>(null);
    const [showPhysicalSsid, setShowPhysicalSsid] = useState(targetBulb === null);

    const fallbackSsid = unifiSsids.find((s) => s.isIot)?.name ?? "";
    const [ssidOverride, setSsidOverride] = useState<string | null>(null);
    const [passwordDraft, setPasswordDraft] = useState<string | null>(null);
    const [showPassword, setShowPassword] = useState(false);
    const [targetSubnet, setTargetSubnet] = useState("");
    const [showAdvancedSubnet, setShowAdvancedSubnet] = useState(false);
    const [guideMode, setGuideMode] = useState<"iphone" | "mac">("iphone");
    const [savingProfile, setSavingProfile] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<WifiMoveResult | null>(null);
    const [copiedCli, setCopiedCli] = useState(false);
    const [copiedPass, setCopiedPass] = useState(false);

    const ssid = ssidOverride ?? (wifiProfile?.default_ssid || fallbackSsid);

    const lookupSavedPassword = useCallback(
        (targetSsid: string): { value: string; source: "saved" | "unifi" | "none" } => {
            const clean = targetSsid.trim();
            if (!clean || !wifiProfile) return { value: "", source: "none" };
            const entries = Object.entries(wifiProfile.passwords_by_ssid ?? {});
            const match = entries.find(([k]) => k.toLowerCase() === clean.toLowerCase());
            if (!match || !match[1]) return { value: "", source: "none" };
            const isExplicitlySaved = (wifiProfile.saved_ssids ?? []).some(
                (s) => s.toLowerCase() === clean.toLowerCase(),
            );
            return { value: match[1], source: isExplicitlySaved ? "saved" : "unifi" };
        },
        [wifiProfile],
    );

    const storedForCurrentSsid = useMemo(() => lookupSavedPassword(ssid), [lookupSavedPassword, ssid]);
    const password = passwordDraft ?? storedForCurrentSsid.value;
    const passwordEdited = passwordDraft !== null && passwordDraft !== storedForCurrentSsid.value;

    const targetBulbWifi = useMemo(() => {
        if (!targetBulb) return null;
        return resolveBulbWifiInfo(
            {
                serial: getLightSerial(targetBulb),
                ip: getLightIp(targetBulb),
                metadata: (targetBulb.metadata ?? {}) as Record<string, unknown>,
                state:
                    typeof targetBulb.state === "object" && targetBulb.state !== null
                        ? (targetBulb.state as Record<string, unknown>)
                        : {},
            },
            wifiMap,
        );
    }, [targetBulb, wifiMap]);

    const watchedSubnets = wifiProfile?.scan_subnets ?? [];

    const activeOptimisticVlan =
        targetBulb && optimisticVlan?.bulbId === targetBulb.id ? optimisticVlan : null;

    const handleMoveVlan = async () => {
        if (!targetBulb || !selectedNet) return;
        const prevOptimistic = optimisticVlan;
        // Optimistically flip `Current` badge & header IMMEDIATELY on tap!
        setOptimisticVlan({
            bulbId: targetBulb.id,
            networkId: selectedNet.id,
            networkName: selectedNet.name,
            vlan: selectedNet.vlan,
            isIot: selectedNet.isIot,
            ip: getLightIp(targetBulb),
        });
        // Also optimistically patch TanStack Query cache so the Lights tile updates right away
        const patchResourcesCache = (netName: string, vlan: number | null, nextIp?: string) => {
            qc.setQueryData<Resource[]>(["resources"], (old) =>
                old?.map((r) => {
                    if (r.id !== targetBulb.id) return r;
                    const prevState =
                        typeof r.state === "object" && r.state !== null
                            ? (r.state as Record<string, unknown>)
                            : {};
                    return {
                        ...r,
                        state: {
                            ...prevState,
                            ...(nextIp ? { ip: nextIp } : {}),
                        },
                        metadata: {
                            ...(r.metadata ?? {}),
                            wifi_network: netName,
                            wifi_vlan: vlan,
                        },
                    };
                }),
            );
        };
        patchResourcesCache(selectedNet.name, selectedNet.vlan);

        setMovingVlan(true);
        setVlanResult(null);
        hapticTap("medium");
        try {
            const res = await api.moveLifxBulbVlan({
                resource_id: targetBulb.id,
                serial: getLightSerial(targetBulb) || null,
                network_id: selectedNet.id,
                network_name: selectedNet.name,
                clear: selectedNet.isDefault,
            });
            const resolvedIp = res.bulb_ip ?? getLightIp(targetBulb);
            setOptimisticVlan({
                bulbId: targetBulb.id,
                networkId: res.network_id || selectedNet.id,
                networkName: res.network_name,
                vlan: res.vlan ?? selectedNet.vlan,
                isIot: selectedNet.isIot,
                ip: resolvedIp,
            });
            patchResourcesCache(res.network_name, res.vlan ?? selectedNet.vlan, res.bulb_ip);
            setVlanResult({
                networkName: res.network_name,
                vlan: res.vlan ?? null,
                subnet: res.subnet ?? "",
                bulbIp: resolvedIp,
                reconnected: res.reconnected,
            });
            hapticTap("success");
            toast.ok(
                res.bulb_ip
                    ? `Moved "${targetBulb.name}" to ${res.network_name} (${res.bulb_ip})!`
                    : res.reconnected
                      ? `Moved "${targetBulb.name}" to ${res.network_name}!`
                      : `Assigned "${targetBulb.name}" to ${res.network_name} — applies when powered on`,
            );
            onMigrated();
            for (const delayMs of [4000, 10000, 18000, 28000]) {
                window.setTimeout(() => {
                    void qc.invalidateQueries({ queryKey: ["resources"] });
                    void qc.invalidateQueries({ queryKey: ["resource", targetBulb.id] });
                    void qc.invalidateQueries({ queryKey: ["live-state"] });
                    void qc.invalidateQueries({ queryKey: ["network-clients"] });
                }, delayMs);
            }
        } catch (err) {
            setOptimisticVlan(prevOptimistic);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.err(err instanceof Error ? err.message : "Failed to move light VLAN");
        } finally {
            setMovingVlan(false);
        }
    };

    const handleSelectSsid = (nextSsid: string) => {
        setSsidOverride(nextSsid);
        setPasswordDraft(null);
        setResult(null);
    };

    const handleSaveCredentials = async () => {
        const cleanSsid = ssid.trim();
        if (!cleanSsid) {
            toast.err("Enter a Wi-Fi network name (SSID) first");
            return;
        }
        setSavingProfile(true);
        hapticTap("medium");
        try {
            await api.saveLifxWifiProfile({
                ssid: cleanSsid,
                password,
                target_subnet: targetSubnet.trim() || null,
            });
            setPasswordDraft(null);
            hapticTap("success");
            toast.ok(`Saved Wi-Fi credentials for "${cleanSsid}"`);
            void qc.invalidateQueries({ queryKey: ["lifx-wifi-profile"] });
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to save Wi-Fi credentials");
        } finally {
            setSavingProfile(false);
        }
    };

    const handleDirectLanMove = async () => {
        const cleanSsid = ssid.trim();
        if (!cleanSsid) {
            toast.err("Select or enter a target Wi-Fi network (SSID)");
            return;
        }
        setBusy(true);
        setResult(null);
        hapticTap("medium");
        try {
            const res = await api.provisionLifxWifi({
                resource_id: targetBulb?.id ?? null,
                serial: targetBulb ? getLightSerial(targetBulb) || null : null,
                bulb_ip: targetBulb ? getLightIp(targetBulb) || null : "172.16.0.1",
                ssid: cleanSsid,
                password: password || null,
                security: password ? 5 : 0,
                target_subnet: targetSubnet.trim() || null,
            });
            const ack = Boolean(res.acknowledged ?? res.provisioned);
            const unreachable = Boolean(res.bulb_unreachable);
            const needsSoftAp = Boolean(res.needs_softap ?? !ack);
            setResult({
                acknowledged: ack,
                bulbUnreachable: unreachable,
                needsSoftAp,
                note: res.note,
                savedSubnets: res.saved_subnets ?? [],
            });
            void qc.invalidateQueries({ queryKey: ["lifx-wifi-profile"] });
            if (ack) {
                hapticTap("success");
                toast.ok(`Bulb rebooting onto "${cleanSsid}"!`);
                onMigrated();
            } else if (unreachable) {
                toast.err("Bulb is powered off or unreachable — flip its switch on first");
            } else {
                toast.info("This bulb requires a 5× switch reset to change Wi-Fi");
            }
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Wi-Fi transfer failed");
        } finally {
            setBusy(false);
        }
    };

    const copyWifiPassword = async () => {
        if (!password) {
            toast.err("Enter a password first");
            return;
        }
        try {
            await navigator.clipboard.writeText(password);
            setCopiedPass(true);
            hapticTap("success");
            toast.ok(`Copied "${ssid.trim() || "Wi-Fi"}" password`);
            window.setTimeout(() => setCopiedPass(false), 1800);
        } catch {
            toast.err("Clipboard unavailable");
        }
    };

    const copySoftApCli = async () => {
        try {
            await navigator.clipboard.writeText(buildSoftApPythonOneLiner(ssid, password));
            setCopiedCli(true);
            hapticTap("success");
            toast.ok("Copied 1-line Mac/Linux SoftAP command");
            window.setTimeout(() => setCopiedCli(false), 2000);
        } catch {
            toast.err("Clipboard unavailable");
        }
    };

    return (
        <div className="space-y-3">
            {/* Target Bulb Picker (when shown in full Wi-Fi/IoT tab) */}
            {onSelectBulbId && (
                <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Target Bulb
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                        {allLifxResources.map((b) => {
                            const active = targetBulb?.id === b.id;
                            const ip = getLightIp(b);
                            const wifi = resolveBulbWifiInfo(
                                {
                                    serial: getLightSerial(b),
                                    ip,
                                    metadata: (b.metadata ?? {}) as Record<string, unknown>,
                                    state:
                                        typeof b.state === "object" && b.state !== null
                                            ? (b.state as Record<string, unknown>)
                                            : {},
                                },
                                wifiMap,
                            );
                            return (
                                <button
                                    key={b.id}
                                    type="button"
                                    onClick={() => {
                                        onSelectBulbId(b.id);
                                        setResult(null);
                                    }}
                                    className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                                    <span className="truncate">{b.name}</span>
                                    {wifi ? (
                                        <span
                                            className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                                                active
                                                    ? "bg-black/20 text-current"
                                                    : wifi.isIot
                                                      ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                      : "bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                                            }`}
                                        >
                                            {wifi.displayLabel}
                                        </span>
                                    ) : ip ? (
                                        <span className="font-mono text-[10px] opacity-75">
                                            .{ip.split(".").pop()}
                                        </span>
                                    ) : null}
                                </button>
                            );
                        })}
                        <button
                            type="button"
                            onClick={() => {
                                onSelectBulbId("__new__");
                                setResult(null);
                            }}
                            className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                targetBulb === null
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-secondary)]"
                            }`}
                        >
                            <Sparkles className="h-3.5 w-3.5 shrink-0" />
                            <span>New Bulb</span>
                        </button>
                    </div>
                </div>
            )}

            {/* Live Current Network Strip for the Selected Bulb */}
            {targetBulb && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
                        <Wifi
                            className={`h-3.5 w-3.5 shrink-0 ${
                                (activeOptimisticVlan?.isIot ?? targetBulbWifi?.isIot)
                                    ? "text-[var(--status-ok)]"
                                    : "text-[var(--accent)]"
                            }`}
                        />
                        <span className="text-[var(--text-muted)]">Current Network:</span>
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                            {activeOptimisticVlan
                                ? `${activeOptimisticVlan.networkName}${activeOptimisticVlan.vlan ? ` (VLAN ${activeOptimisticVlan.vlan})` : ""}`
                                : (targetBulbWifi?.displayLabel ?? "Checking UniFi…")}
                        </span>
                        {targetBulb.firmware_version && (
                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                · v{targetBulb.firmware_version}
                            </span>
                        )}
                    </div>
                    <div className="flex items-center gap-1.5">
                        {(activeOptimisticVlan?.ip || getLightIp(targetBulb)) && (
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                {activeOptimisticVlan?.ip || getLightIp(targetBulb)}
                            </span>
                        )}
                        {(activeOptimisticVlan?.isIot ?? targetBulbWifi?.isIot) && (
                            <Badge tone="ok">On IoT</Badge>
                        )}
                    </div>
                </div>
            )}

            {/* ── INSTANT 1-TAP UNIFI VLAN OVERRIDE (ZERO RESET / ZERO PASSWORD!) ── */}
            {targetBulb && unifiNetworks.length > 0 && (
                <div className="space-y-3 rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/15 p-3.5">
                    <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <span>1-Tap Move via UniFi VLAN</span>
                        </div>
                        <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                            Places this bulb directly onto any UniFi VLAN — zero switch flipping, zero
                            re-pairing, works even if flipped off.
                        </p>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                        {unifiNetworks.map((net) => {
                            const active = selectedNet?.id === net.id;
                            const isCurrent = activeOptimisticVlan
                                ? activeOptimisticVlan.networkId === net.id ||
                                  activeOptimisticVlan.networkName.toLowerCase() === net.name.toLowerCase()
                                : targetBulbWifi?.overrideEnabled && targetBulbWifi.overrideId
                                  ? targetBulbWifi.overrideId === net.id
                                  : net.vlan !== null && targetBulbWifi?.vlan !== null
                                    ? targetBulbWifi?.vlan === net.vlan
                                    : Boolean(targetBulbWifi?.network) &&
                                      targetBulbWifi?.network.toLowerCase() === net.name.toLowerCase();
                            return (
                                <button
                                    key={net.id}
                                    type="button"
                                    onClick={() => {
                                        setSelectedNetIdOverride(net.id);
                                        setVlanResult(null);
                                    }}
                                    className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span>{net.name}</span>
                                    {net.vlan !== null && (
                                        <span className="font-mono text-[10px] opacity-75">
                                            VLAN {net.vlan}
                                        </span>
                                    )}
                                    {isCurrent && (
                                        <span
                                            className={`rounded px-1 py-0.5 text-[9.5px] font-bold ${
                                                active
                                                    ? "bg-black/20 text-current"
                                                    : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                            }`}
                                        >
                                            Current
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    <Button
                        variant="primary"
                        disabled={movingVlan || !selectedNet}
                        onClick={() => void handleMoveVlan()}
                        className="min-h-[44px] w-full"
                    >
                        <ArrowRightLeft className="h-4 w-4" />
                        {movingVlan
                            ? `Moving "${targetBulb.name}" to ${selectedNet?.name ?? "VLAN"}…`
                            : `Move "${targetBulb.name}" to ${selectedNet?.name ?? "IoT"} (1-Tap)`}
                    </Button>

                    {vlanResult && (
                        <div className="rounded-xl border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] p-2.5 text-xs text-[var(--status-ok)]">
                            <div className="font-semibold">
                                {vlanResult.reconnected
                                    ? `Moved to ${vlanResult.networkName}${vlanResult.vlan ? ` (VLAN ${vlanResult.vlan})` : ""}!`
                                    : `Saved ${vlanResult.networkName} override in UniFi!`}
                            </div>
                            <p className="mt-0.5 opacity-90">
                                {vlanResult.reconnected
                                    ? `UniFi reconnected "${targetBulb.name}" onto ${vlanResult.bulbIp || vlanResult.subnet || vlanResult.networkName}. Its Name & Room stay intact.`
                                    : `Bulb is currently powered off — UniFi will put it straight onto ${vlanResult.networkName} the moment power returns.`}
                            </p>
                        </div>
                    )}
                </div>
            )}

            {/* ── ADVANCED / BRAND-NEW BULB PHYSICAL WI-FI SSID SETUP (COLLAPSIBLE) ── */}
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/20 p-3">
                <button
                    type="button"
                    onClick={() => setShowPhysicalSsid((v) => !v)}
                    className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                    <span>
                        {targetBulb
                            ? "Advanced: Physical Wi-Fi SSID & Saved Password"
                            : "Brand-New Bulb Wi-Fi Setup & Saved Password"}
                    </span>
                    {showPhysicalSsid ? (
                        <ChevronUp className="h-4 w-4 text-[var(--text-muted)]" />
                    ) : (
                        <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
                    )}
                </button>

                {showPhysicalSsid && (
                    <div className="mt-3 space-y-3 border-t border-[var(--border-subtle)]/60 pt-3">
                        {unifiSsids.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                                {unifiSsids.map((w) => {
                                    const active = ssid.trim().toLowerCase() === w.name.toLowerCase();
                                    return (
                                        <button
                                            key={w.name}
                                            type="button"
                                            onClick={() => handleSelectSsid(w.name)}
                                            className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                            }`}
                                        >
                                            <Wifi className="h-3 w-3 shrink-0" />
                                            <span>{w.name}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Saved Wi-Fi Password
                                </span>
                                {passwordEdited ? (
                                    <Badge tone="warn">Unsaved</Badge>
                                ) : storedForCurrentSsid.source === "saved" ? (
                                    <Badge tone="ok">Saved ✓</Badge>
                                ) : storedForCurrentSsid.source === "unifi" ? (
                                    <Badge tone="ok">From UniFi ✓</Badge>
                                ) : (
                                    <Badge tone="neutral">Not saved</Badge>
                                )}
                            </div>

                            <input
                                value={ssid}
                                onChange={(e) => {
                                    setSsidOverride(e.target.value);
                                    setPasswordDraft(null);
                                }}
                                placeholder="Wi-Fi Name (SSID)"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                            />

                            <div className="flex items-center gap-1.5">
                                <div className="relative min-w-0 flex-1">
                                    <input
                                        type={showPassword ? "text" : "password"}
                                        value={password}
                                        onChange={(e) => setPasswordDraft(e.target.value)}
                                        placeholder="Wi-Fi Password (editable anytime)"
                                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-10 pl-3 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword((v) => !v)}
                                        aria-label={
                                            showPassword ? "Hide Wi-Fi password" : "Show Wi-Fi password"
                                        }
                                        className="absolute top-1/2 right-2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    >
                                        {showPassword ? (
                                            <EyeOff className="h-4 w-4" />
                                        ) : (
                                            <Eye className="h-4 w-4" />
                                        )}
                                    </button>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => void copyWifiPassword()}
                                    disabled={!password}
                                    title="Copy Wi-Fi password"
                                    aria-label="Copy Wi-Fi password"
                                    className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)] disabled:opacity-40 sm:h-9 sm:w-9"
                                >
                                    {copiedPass ? (
                                        <Check className="h-4 w-4 text-[var(--status-ok)]" />
                                    ) : (
                                        <Copy className="h-4 w-4" />
                                    )}
                                </button>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowAdvancedSubnet((v) => !v)}
                                    className="cursor-pointer text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                >
                                    {showAdvancedSubnet
                                        ? "Hide Subnet"
                                        : watchedSubnets.length > 0
                                          ? `Watching ${watchedSubnets.join(", ")}`
                                          : "Add IoT Subnet"}
                                </button>
                                <Button
                                    size="sm"
                                    variant={
                                        passwordEdited || storedForCurrentSsid.source === "none"
                                            ? "primary"
                                            : "secondary"
                                    }
                                    disabled={savingProfile || !ssid.trim()}
                                    onClick={() => void handleSaveCredentials()}
                                >
                                    <Save className="h-3.5 w-3.5" />
                                    {savingProfile ? "Saving…" : "Save Password"}
                                </Button>
                            </div>

                            {showAdvancedSubnet && (
                                <input
                                    value={targetSubnet}
                                    onChange={(e) => setTargetSubnet(e.target.value)}
                                    placeholder="IoT Subnet CIDR (e.g. 192.168.20.0/24)"
                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            )}
                        </div>

                        <div className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-1">
                            <button
                                type="button"
                                onClick={() => setGuideMode("iphone")}
                                className={`flex min-h-[34px] cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${
                                    guideMode === "iphone"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-secondary)]"
                                }`}
                            >
                                <Smartphone className="h-3.5 w-3.5" />
                                On iPhone
                            </button>
                            <button
                                type="button"
                                onClick={() => setGuideMode("mac")}
                                className={`flex min-h-[34px] cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${
                                    guideMode === "mac"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-secondary)]"
                                }`}
                            >
                                <Laptop className="h-3.5 w-3.5" />
                                On Mac (SoftAP)
                            </button>
                        </div>

                        {guideMode === "iphone" ? (
                            <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                For a brand-new bulb not on Wi-Fi yet: pair it onto{" "}
                                <strong className="text-[var(--text-primary)]">
                                    {ssid.trim() || "your Wi-Fi"}
                                </strong>{" "}
                                (use the copy button above for the password) — then tap <strong>Scan</strong>{" "}
                                in Sentinel to claim it.
                            </p>
                        ) : (
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => void copySoftApCli()}
                                disabled={!ssid.trim()}
                                className="min-h-[40px] w-full"
                            >
                                {copiedCli ? (
                                    <Check className="h-3.5 w-3.5" />
                                ) : (
                                    <Copy className="h-3.5 w-3.5" />
                                )}
                                {copiedCli
                                    ? "Copied 1-Line SoftAP Command!"
                                    : `Copy 1-Line SoftAP Command for "${ssid.trim() || "IoT"}"`}
                            </Button>
                        )}

                        {targetBulb && (
                            <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy || !ssid.trim()}
                                onClick={() => void handleDirectLanMove()}
                                className="min-h-[36px] w-full"
                            >
                                <ArrowRightLeft className="h-3.5 w-3.5" />
                                {busy ? "Testing…" : "Try Legacy LAN SSID Push (v2.x bulbs)"}
                            </Button>
                        )}

                        {result && (
                            <div
                                className={`rounded-xl border p-2.5 text-xs leading-relaxed ${
                                    result.acknowledged
                                        ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                        : "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                }`}
                            >
                                <p className="opacity-90">{result.note}</p>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

export function LifxSetupModal({
    open,
    onOpenChange,
    existingRooms = [],
    initialBulb = null,
    currentRoom = "",
    initialTab = "qr",
    initialExpandWifi = false,
    onConfigured,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    existingRooms?: string[];
    initialBulb?: Resource | null;
    currentRoom?: string;
    initialTab?: "qr" | "scan" | "discover" | "wifi";
    initialExpandWifi?: boolean;
    onConfigured?: () => void;
}) {
    const qc = useQueryClient();
    const isEditMode = Boolean(initialBulb);
    const { data: allResources = [] } = useQuery(sentinelQueries.resources());
    const { data: lanClientsResp } = useQuery({
        queryKey: ["network-clients"],
        queryFn: api.listLanClients,
        staleTime: 30_000,
    });
    const { data: integrations = [] } = useQuery({
        queryKey: ["integrations"],
        queryFn: api.listIntegrations,
        staleTime: 60_000,
    });
    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
        staleTime: 60_000,
    });

    const wifiCapableInstances = useMemo(() => {
        const wifiKeys = new Set(
            descriptors
                .filter((d: IntegrationDescriptor) =>
                    d.setup_flows?.some(
                        (fl) => fl.flow_type === "wifi_migrate" || fl.flow_type === "qr_code",
                    ),
                )
                .map((d) => d.provider_key),
        );
        return new Set(integrations.filter((i) => wifiKeys.has(i.provider_key)).map((i) => i.id));
    }, [descriptors, integrations]);

    const existingLifxResources = useMemo(
        () =>
            allResources.filter((r) => {
                if ((r.kind as string) !== "light") return false;
                if (wifiCapableInstances.has(r.integration_instance_id)) return true;
                return getLightIp(r).length > 0 && getLightSerial(r).length > 0;
            }),
        [allResources, wifiCapableInstances],
    );

    const addedSerials = useMemo(() => {
        const set = new Set<string>();
        for (const r of existingLifxResources) {
            const s = getLightSerial(r);
            if (s) set.add(s);
        }
        return set;
    }, [existingLifxResources]);

    const unifiSsids = useMemo(() => extractUniFiSsids(allResources), [allResources]);
    const unifiNetworks = useMemo(() => extractUniFiNetworks(allResources), [allResources]);
    const wifiMap = useMemo(
        () => buildLanClientWifiMap(lanClientsResp?.clients ?? [], allResources),
        [allResources, lanClientsResp],
    );

    type ModalTab = "qr" | "discover" | "wifi";
    const resolvedInitialTab: ModalTab =
        initialTab === "discover" ? "discover" : initialTab === "wifi" ? "wifi" : "qr";
    const [activeTab, setActiveTab] = useState<ModalTab>(resolvedInitialTab);
    const [scannedQrRaw, setScannedQrRaw] = useState<string>("");
    const [scannedQrParsed, setScannedQrParsed] = useState<ParsedMatterQr | null>(null);
    const [qrScannerKey, setQrScannerKey] = useState(0);

    // Persistent "Scan Before Install" vault for unpowered Matter fixtures whose QR sticker
    // sits on the back of the housing (persisted in Sentinel server preferences + localStorage).
    const [pendingFixtures, setPendingFixtures] = useState<PendingMatterFixture[]>(() =>
        readLocalPendingFixtures(),
    );
    const [activePendingId, setActivePendingId] = useState<string | null>(null);
    const [pendingFixtureName, setPendingFixtureName] = useState("");
    const [pendingFixtureRoom, setPendingFixtureRoom] = useState("");
    const [pendingTargetNetId, setPendingTargetNetId] = useState<string | null>(null);
    const [savingPending, setSavingPending] = useState(false);

    const activePendingFixture = useMemo(
        () => pendingFixtures.find((f) => f.id === activePendingId) ?? null,
        [activePendingId, pendingFixtures],
    );

    const defaultIotNetwork = useMemo(() => unifiNetworks.find((n) => n.isIot) ?? null, [unifiNetworks]);
    const effectivePendingNetId = pendingTargetNetId ?? defaultIotNetwork?.id ?? "";

    // Hydrate saved pending Matter fixtures from Sentinel server preferences on open
    useEffect(() => {
        if (!open || isEditMode) return;
        let cancelled = false;
        void api
            .getPreference(PENDING_MATTER_PREF_KEY)
            .then((resp) => {
                if (cancelled) return;
                const val =
                    resp && typeof resp === "object" && "value" in resp
                        ? (resp as { value?: unknown }).value
                        : resp;
                const serverItems = sanitizePendingFixtures(val);
                if (serverItems.length > 0) {
                    setPendingFixtures(serverItems);
                    writeLocalPendingFixtures(serverItems);
                }
            })
            .catch(() => {
                // Fall back cleanly to localStorage mirror
            });
        return () => {
            cancelled = true;
        };
    }, [isEditMode, open]);

    const persistPendingFixtures = useCallback(async (next: PendingMatterFixture[]) => {
        setPendingFixtures(next);
        writeLocalPendingFixtures(next);
        try {
            await api.putPreference(PENDING_MATTER_PREF_KEY, next);
        } catch {
            // Local mirror still preserves the code even if offline
        }
    }, []);

    const handleSavePendingFixture = async () => {
        const cleanRaw = scannedQrRaw.trim();
        if (!cleanRaw) {
            toast.err("Scan or enter a Matter QR code first");
            return;
        }
        setSavingPending(true);
        try {
            const targetNet = unifiNetworks.find((n) => n.id === effectivePendingNetId) ?? null;
            const entry: PendingMatterFixture = {
                id: `mf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                raw_code: cleanRaw,
                manual_code: scannedQrParsed?.formatted_manual_code ?? null,
                vendor_name: scannedQrParsed?.vendor_name ?? null,
                fixture_name: pendingFixtureName.trim(),
                room_name: pendingFixtureRoom.trim(),
                target_network_id: targetNet?.id ?? null,
                target_network_name: targetNet?.name ?? null,
                saved_at: new Date().toISOString(),
            };
            const deduped = pendingFixtures.filter((f) => f.raw_code !== cleanRaw);
            await persistPendingFixtures([entry, ...deduped]);
            hapticTap("success");
            toast.ok(
                entry.fixture_name
                    ? `Saved "${entry.fixture_name}" — ready to wire & power on!`
                    : "Saved Matter QR code — ready to wire & power on!",
            );
            // Reset scanner inputs so user can scan another unpowered fixture right away
            setScannedQrRaw("");
            setScannedQrParsed(null);
            setPendingFixtureName("");
            setPendingFixtureRoom("");
            setQrScannerKey((k) => k + 1);
        } finally {
            setSavingPending(false);
        }
    };

    const handleRemovePendingFixture = async (id: string) => {
        const next = pendingFixtures.filter((f) => f.id !== id);
        if (activePendingId === id) {
            setActivePendingId(null);
        }
        await persistPendingFixtures(next);
        toast.info("Removed saved Matter fixture");
    };

    // Selected bulb ID on the Wi-Fi / IoT tab ("__new__" means brand-new SoftAP bulb)
    const [selectedWifiBulbId, setSelectedWifiBulbId] = useState<string>(
        () => existingLifxResources[0]?.id ?? "__new__",
    );

    // Discovery state
    const [scanning, setScanning] = useState(false);
    const [hasScanned, setHasScanned] = useState(false);
    const [bulbs, setBulbs] = useState<DiscoveredLifxBulb[]>([]);
    const [drafts, setDrafts] = useState<Record<string, BulbDraft>>({});
    const [showNetworkOptions, setShowNetworkOptions] = useState(false);
    const [showAlreadyAdded, setShowAlreadyAdded] = useState(false);
    const [extraSubnets, setExtraSubnets] = useState("");
    const [extraIps, setExtraIps] = useState("");
    const [connectingAll, setConnectingAll] = useState(false);
    const [discoverError, setDiscoverError] = useState<string | null>(null);

    // Edit-existing-bulb state
    const initialMeta = (initialBulb?.metadata ?? {}) as Record<string, unknown>;
    const initialState =
        typeof initialBulb?.state === "object" && initialBulb.state !== null
            ? (initialBulb.state as Record<string, unknown>)
            : {};
    const initialSerial = initialBulb ? getLightSerial(initialBulb) : "";
    const initialIp = initialBulb ? getLightIp(initialBulb) : "";
    const initialRoom =
        initialMeta.sentinel_room_cleared === true
            ? ""
            : (typeof initialMeta.sentinel_room_name === "string" && initialMeta.sentinel_room_name.trim()) ||
              (typeof initialState.room_name === "string" && initialState.room_name.trim()) ||
              (typeof initialMeta.room_name === "string" && initialMeta.room_name.trim()) ||
              (typeof initialMeta.lifx_room === "string" && initialMeta.lifx_room.trim()) ||
              currentRoom.trim() ||
              "";
    const initialSavedMatter =
        typeof initialMeta.matter_setup_code === "string"
            ? initialMeta.matter_setup_code
            : typeof initialMeta.matter_code === "string"
              ? initialMeta.matter_code
              : "";

    const editWifiInfo = useMemo(() => {
        if (!initialBulb) return null;
        return resolveBulbWifiInfo(
            {
                serial: initialSerial,
                ip: initialIp,
                metadata: (initialBulb.metadata ?? {}) as Record<string, unknown>,
                state:
                    typeof initialBulb.state === "object" && initialBulb.state !== null
                        ? (initialBulb.state as Record<string, unknown>)
                        : {},
            },
            wifiMap,
        );
    }, [initialBulb, initialIp, initialSerial, wifiMap]);

    const [editName, setEditName] = useState(initialBulb?.name ?? "");
    const [editRoom, setEditRoom] = useState(initialRoom);
    const [editMatterCode, setEditMatterCode] = useState(initialSavedMatter);
    const [editVlanIdOverride, setEditVlanIdOverride] = useState<string | null>(null);
    const [showEditWifiMove, setShowEditWifiMove] = useState(initialExpandWifi);
    const [showEditQrScanner, setShowEditQrScanner] = useState(false);

    const currentEditNet = useMemo(() => {
        if (!editWifiInfo || unifiNetworks.length === 0) return null;
        if (editWifiInfo.overrideEnabled && editWifiInfo.overrideId) {
            const byId = unifiNetworks.find((n) => n.id === editWifiInfo.overrideId);
            if (byId) return byId;
        }
        if (editWifiInfo.vlan !== null) {
            const byVlan = unifiNetworks.find((n) => n.vlan === editWifiInfo.vlan);
            if (byVlan) return byVlan;
        }
        if (editWifiInfo.network) {
            const byName = unifiNetworks.find(
                (n) => n.name.toLowerCase() === editWifiInfo.network.toLowerCase(),
            );
            if (byName) return byName;
        }
        return unifiNetworks.find((n) => n.isDefault) ?? null;
    }, [editWifiInfo, unifiNetworks]);

    const selectedEditNetId = editVlanIdOverride ?? currentEditNet?.id ?? "";
    const selectedEditNet = useMemo(
        () => unifiNetworks.find((n) => n.id === selectedEditNetId) ?? null,
        [selectedEditNetId, unifiNetworks],
    );
    const [savingEdit, setSavingEdit] = useState(false);
    const [blinkingEdit, setBlinkingEdit] = useState(false);
    const [togglingHomeKit, setTogglingHomeKit] = useState(false);
    const [bridgedOverride, setBridgedOverride] = useState<boolean | null>(null);
    const isBridgedToAppleHome = bridgedOverride ?? initialBulb?.apple_home_mode === "bridged_by_sentinel";

    const handleToggleHomeKitBridge = async (next: boolean) => {
        if (!initialBulb) return;
        setTogglingHomeKit(true);
        setBridgedOverride(next);
        hapticTap("light");
        try {
            await api.executeCommand({
                command_name: "homekit.publish_resource",
                resource_id: initialBulb.id,
                input: { published: next },
            });
            hapticTap("success");
            toast.ok(
                next
                    ? `Bridged "${initialBulb.name}" to Apple Home`
                    : `Removed duplicate "${initialBulb.name}" from Sentinel HomeKit Bridge`,
            );
            void qc.invalidateQueries({ queryKey: ["homekit-published"] });
            void qc.invalidateQueries({ queryKey: ["homekit-status"] });
            invalidateLighting();
        } catch (err) {
            setBridgedOverride(!next);
            toast.err(err instanceof Error ? err.message : "Failed to update Apple Home bridge");
        } finally {
            setTogglingHomeKit(false);
        }
    };

    const newBulbs = useMemo(
        () => bulbs.filter((b) => !addedSerials.has(b.serial.toLowerCase())),
        [addedSerials, bulbs],
    );
    const alreadyAddedBulbs = useMemo(
        () => bulbs.filter((b) => addedSerials.has(b.serial.toLowerCase())),
        [addedSerials, bulbs],
    );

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
        if (initialBulb?.id) {
            void qc.invalidateQueries({ queryKey: ["resource", initialBulb.id] });
        }
        void qc.invalidateQueries({ queryKey: ["integrations"] });
        void qc.invalidateQueries({ queryKey: ["discovered-devices"] });
        void qc.invalidateQueries({ queryKey: ["network-clients"] });
        onConfigured?.();
    }, [initialBulb, onConfigured, qc]);

    const runDiscovery = useCallback(
        async (silent = false) => {
            if (!silent) {
                setScanning(true);
                setDiscoverError(null);
            }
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
                        const usePending = idx === 0 && Boolean(activePendingFixture);
                        next[b.serial] = existing
                            ? {
                                  ...existing,
                                  name:
                                      usePending && activePendingFixture?.fixture_name
                                          ? activePendingFixture.fixture_name
                                          : existing.name,
                                  room:
                                      usePending && activePendingFixture?.room_name
                                          ? activePendingFixture.room_name
                                          : existing.room,
                                  attachScannedQr:
                                      existing.attachScannedQr || (idx === 0 && Boolean(scannedQrRaw)),
                              }
                            : {
                                  name:
                                      (usePending && activePendingFixture?.fixture_name) ||
                                      b.label ||
                                      `Bulb ${b.serial.slice(-4).toUpperCase()}`,
                                  room:
                                      (usePending && activePendingFixture?.room_name) ||
                                      (b.group_label && b.group_label !== "Unassigned" ? b.group_label : ""),
                                  attachScannedQr: idx === 0 && Boolean(scannedQrRaw),
                                  saving: false,
                                  saved: false,
                              };
                    });
                    return next;
                });
                const unseenCount = found.filter((b) => !addedSerials.has(b.serial.toLowerCase())).length;
                if (!silent) {
                    if (unseenCount > 0) {
                        toast.ok(`Found ${unseenCount} new Wi-Fi ${unseenCount === 1 ? "bulb" : "bulbs"}`);
                    } else if (found.length > 0) {
                        toast.info(`All ${found.length} Wi-Fi bulbs on network are already added`);
                    } else {
                        toast.info("No new Wi-Fi bulbs answered yet");
                    }
                } else if (unseenCount > 0) {
                    hapticTap("success");
                    toast.ok(`Detected ${unseenCount} new bulb on your network!`);
                }
            } catch (err) {
                if (!silent) {
                    setDiscoverError(err instanceof Error ? err.message : "Wi-Fi bulb discovery failed");
                }
            } finally {
                if (!silent) {
                    setScanning(false);
                }
            }
        },
        [activePendingFixture, addedSerials, extraIps, extraSubnets, scannedQrRaw],
    );

    const handleActivatePendingFixture = (fixture: PendingMatterFixture) => {
        setActivePendingId(fixture.id);
        setScannedQrRaw(fixture.raw_code);
        setScannedQrParsed({
            valid: true,
            raw: fixture.raw_code,
            kind: fixture.raw_code.toUpperCase().startsWith("MT:") ? "matter_qr" : "matter_manual_code",
            vendor_name: fixture.vendor_name,
            formatted_manual_code: fixture.manual_code,
            notes: "Loaded from Saved Fixtures vault — power on the fixture and it will connect automatically.",
        });
        setDrafts((prev) => {
            const next = { ...prev };
            for (const b of newBulbs) {
                next[b.serial] = {
                    name: fixture.fixture_name || prev[b.serial]?.name || b.label,
                    room: fixture.room_name || prev[b.serial]?.room || "",
                    attachScannedQr: true,
                    saving: false,
                    saved: false,
                };
            }
            return next;
        });
        void runDiscovery(false);
    };

    const autoScanTriggeredRef = useRef(false);
    useEffect(() => {
        if (!open || isEditMode || autoScanTriggeredRef.current) {
            return;
        }
        autoScanTriggeredRef.current = true;
        const timer = window.setTimeout(() => {
            void runDiscovery(activeTab === "qr");
        }, 0);
        return () => window.clearTimeout(timer);
    }, [activeTab, isEditMode, open, runDiscovery]);

    const liveListening =
        open && !isEditMode && activeTab === "qr" && Boolean(scannedQrRaw) && newBulbs.length === 0;

    // While a Matter QR code has been scanned on the Scan QR tab and no new bulb has
    // appeared yet, quietly listen on LAN & IoT every 4s so the bulb pops up automatically!
    useEffect(() => {
        if (!liveListening) {
            return;
        }
        const timer = window.setInterval(() => {
            void runDiscovery(true);
        }, 4000);
        return () => {
            window.clearInterval(timer);
        };
    }, [liveListening, runDiscovery]);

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
            // If this bulb was connected from a Saved Fixture with a target VLAN (e.g. IoT),
            // automatically move it onto that UniFi VLAN right away!
            let movedNetName: string | null = null;
            if (activePendingFixture?.target_network_id) {
                try {
                    await api.moveLifxBulbVlan({
                        serial: bulb.serial,
                        network_id: activePendingFixture.target_network_id,
                        network_name: activePendingFixture.target_network_name ?? undefined,
                        clear: false,
                    });
                    movedNetName = activePendingFixture.target_network_name ?? "IoT";
                } catch {
                    // Bulb is still added & configured even if VLAN move needs a retry
                }
            }
            if (activePendingFixture) {
                const remaining = pendingFixtures.filter((f) => f.id !== activePendingFixture.id);
                setActivePendingId(null);
                void persistPendingFixtures(remaining);
            }
            setDrafts((prev) => ({
                ...prev,
                [bulb.serial]: { ...draft, saving: false, saved: true },
            }));
            hapticTap("success");
            toast.ok(
                `${cleanRoom ? `Added "${cleanName}" to ${cleanRoom}` : `Added "${cleanName}"`}${
                    movedNetName ? ` · Moving to ${movedNetName}` : ""
                }${res.homekit_published !== false ? " · Published to Apple Home" : ""}`,
            );
            invalidateLighting();
            if (movedNetName) {
                for (const delay of [5000, 12000, 22000]) {
                    window.setTimeout(() => {
                        void qc.invalidateQueries({ queryKey: ["resources"] });
                        void qc.invalidateQueries({ queryKey: ["network-clients"] });
                    }, delay);
                }
            }
        } catch (err) {
            setDrafts((prev) => ({
                ...prev,
                [bulb.serial]: { ...draft, saving: false, saved: false },
            }));
            toast.err(err instanceof Error ? err.message : "Failed to save LIFX bulb");
        }
    };

    const handleAddAllNew = async () => {
        if (newBulbs.length === 0) return;
        setConnectingAll(true);
        try {
            const matterMap: Record<string, string> = {};
            for (const b of newBulbs) {
                const d = drafts[b.serial];
                if (d?.attachScannedQr && scannedQrRaw) {
                    matterMap[b.serial] = scannedQrRaw;
                }
            }
            const inst = await api.connectLifx({
                name: "LIFX Wi-Fi Lights",
                target_ips: [...parseCsvList(extraIps), ...newBulbs.map((b) => b.ip)],
                scan_subnets: parseCsvList(extraSubnets),
                bulb_matter_codes: matterMap,
            });
            hapticTap("success");
            toast.ok(`Added ${newBulbs.length} new bulbs to "${inst.name}" & Apple Home`);
            invalidateLighting();
            onOpenChange(false);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to connect LIFX");
        } finally {
            setConnectingAll(false);
        }
    };

    const handleBlinkExisting = async () => {
        if (!initialBulb) return;
        setBlinkingEdit(true);
        hapticTap("light");
        try {
            await api.executeCommand({
                resource_id: initialBulb.id,
                command_name: "light.identify",
                input: {},
            });
            toast.ok(`Blinked "${initialBulb.name}"`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not blink bulb");
        } finally {
            setBlinkingEdit(false);
        }
    };

    const handleSaveExistingEdit = async () => {
        if (!initialBulb) return;
        const cleanName = editName.trim();
        const cleanRoom = editRoom.trim();
        const cleanMatter = editMatterCode.trim();
        if (!cleanName) {
            toast.err("Bulb name cannot be empty");
            return;
        }
        const nameChanged = cleanName !== (initialBulb.name ?? "").trim();
        const wantsClearRoom = cleanRoom.length === 0 && initialRoom.length > 0;
        const roomChanged = cleanRoom.length > 0 && cleanRoom.toLowerCase() !== initialRoom.toLowerCase();
        const matterChanged = cleanMatter !== initialSavedMatter.trim();
        const vlanChanged = Boolean(selectedEditNet) && selectedEditNet?.id !== (currentEditNet?.id ?? "");
        const needsBulbConfig = nameChanged || roomChanged || wantsClearRoom || matterChanged;

        if (!needsBulbConfig && !vlanChanged) {
            onOpenChange(false);
            return;
        }
        setSavingEdit(true);
        hapticTap("medium");
        try {
            if (needsBulbConfig) {
                // Always route through `configureLifxBulb` so Command Bus writes (`light.set_label`,
                // `light.set_room`), `sentinel_room_cleared` persistence, NVRAM settle, and full
                // LightGroup room reconciliation happen atomically in one request.
                await api.configureLifxBulb({
                    resource_id: initialBulb.id,
                    serial: initialSerial || null,
                    ip: initialIp || null,
                    name: nameChanged ? cleanName : null,
                    room_name: roomChanged ? cleanRoom : null,
                    clear_room: wantsClearRoom,
                    matter_code: matterChanged ? cleanMatter || null : null,
                });
            }
            if (vlanChanged && selectedEditNet) {
                // Optimistically patch the bulb's VLAN in TanStack Query cache right away
                qc.setQueryData<Resource[]>(["resources"], (old) =>
                    old?.map((r) =>
                        r.id === initialBulb.id
                            ? {
                                  ...r,
                                  metadata: {
                                      ...(r.metadata ?? {}),
                                      wifi_network: selectedEditNet.name,
                                      wifi_vlan: selectedEditNet.vlan,
                                  },
                              }
                            : r,
                    ),
                );
                await api.moveLifxBulbVlan({
                    resource_id: initialBulb.id,
                    serial: initialSerial || null,
                    network_id: selectedEditNet.id,
                    network_name: selectedEditNet.name,
                    clear: selectedEditNet.isDefault,
                });
                // Follow-up refreshes as background DHCP reconciliation completes
                for (const delayMs of [5000, 12000, 22000, 32000]) {
                    window.setTimeout(() => {
                        void qc.invalidateQueries({ queryKey: ["resources"] });
                        void qc.invalidateQueries({ queryKey: ["resource", initialBulb.id] });
                        void qc.invalidateQueries({ queryKey: ["live-state"] });
                        void qc.invalidateQueries({ queryKey: ["network-clients"] });
                    }, delayMs);
                }
            }
            hapticTap("success");
            const summaryParts: string[] = [];
            if (nameChanged) summaryParts.push(`renamed to "${cleanName}"`);
            if (wantsClearRoom) summaryParts.push(`removed from ${initialRoom}`);
            else if (roomChanged) summaryParts.push(`moved to ${cleanRoom}`);
            if (vlanChanged && selectedEditNet) {
                summaryParts.push(
                    `network → ${selectedEditNet.name}${selectedEditNet.vlan ? ` (VLAN ${selectedEditNet.vlan})` : ""}`,
                );
            }
            toast.ok(summaryParts.length > 0 ? `Saved: ${summaryParts.join(" · ")}` : "Saved light changes");
            invalidateLighting();
            onOpenChange(false);
        } catch (err) {
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.err(err instanceof Error ? err.message : "Failed to update light");
        } finally {
            setSavingEdit(false);
        }
    };

    const selectedWifiTarget = useMemo(() => {
        if (selectedWifiBulbId === "__new__") return null;
        return existingLifxResources.find((r) => r.id === selectedWifiBulbId) ?? null;
    }, [existingLifxResources, selectedWifiBulbId]);

    return (
        <ModalDialog
            open={open}
            size="md"
            onOpenChange={onOpenChange}
            title={isEditMode ? (initialBulb?.name ?? "Configure Light") : "Add Light · Matter QR"}
            description={
                isEditMode
                    ? "Rename, change room, or move this lamp to your IoT Wi-Fi."
                    : "Scan a Matter QR code directly in Sentinel, or discover Wi-Fi bulbs on LAN & IoT."
            }
        >
            {isEditMode && initialBulb ? (
                <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2.5 text-xs text-[var(--text-secondary)]">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <Wifi
                                className={`h-3.5 w-3.5 shrink-0 ${
                                    editWifiInfo?.isIot ? "text-[var(--status-ok)]" : "text-[var(--accent)]"
                                }`}
                            />
                            {editWifiInfo ? (
                                <Badge tone={editWifiInfo.isIot ? "ok" : "neutral"}>
                                    Wi-Fi: {editWifiInfo.displayLabel}
                                    {editWifiInfo.vlan ? ` (VLAN ${editWifiInfo.vlan})` : ""}
                                </Badge>
                            ) : null}
                            <span className="font-mono text-[11.5px]">{initialIp || "LAN"}</span>
                            {initialSerial && (
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                    · {initialSerial.slice(-6)}
                                </span>
                            )}
                            <Badge tone={isBridgedToAppleHome ? "ok" : "neutral"}>
                                {isBridgedToAppleHome ? "Sentinel Bridge" : "Apple Home Native"}
                            </Badge>
                        </div>
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={blinkingEdit}
                            onClick={() => void handleBlinkExisting()}
                        >
                            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                            {blinkingEdit ? "Blinking…" : "Blink Bulb"}
                        </Button>
                    </div>

                    <div className="space-y-3">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Bulb Name
                            </label>
                            <input
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                placeholder="e.g. Nightstand Left"
                                className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                            />
                        </div>

                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Room (merges automatically with existing rooms)
                            </label>
                            <input
                                value={editRoom}
                                onChange={(e) => setEditRoom(e.target.value)}
                                placeholder="Leave empty for No Room, or enter a room name"
                                className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                            />
                            <div className="mt-2 flex flex-wrap gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => setEditRoom("")}
                                    className={`inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded-full border px-3 text-xs font-medium transition ${
                                        editRoom.trim() === ""
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <X className="h-3 w-3" />
                                    No Room
                                </button>
                                {roomSuggestions.map((rm) => {
                                    const active = editRoom.trim().toLowerCase() === rm.toLowerCase();
                                    return (
                                        <button
                                            key={rm}
                                            type="button"
                                            onClick={() => setEditRoom(rm)}
                                            className={`min-h-[32px] cursor-pointer rounded-full border px-3 text-xs font-medium transition ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)]"
                                            }`}
                                        >
                                            {rm}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* First-Class UniFi Network / VLAN Picker — saves with the single Save Changes button! */}
                        {unifiNetworks.length > 0 && (
                            <div>
                                <div className="mb-1.5 flex items-center justify-between gap-2">
                                    <label className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                                        <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        Network / VLAN (via UniFi — no reset)
                                    </label>
                                    {selectedEditNet && selectedEditNet.id !== (currentEditNet?.id ?? "") && (
                                        <Badge tone="accent">Will move on Save</Badge>
                                    )}
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {unifiNetworks.map((net) => {
                                        const selected = selectedEditNet?.id === net.id;
                                        const isCurrent = currentEditNet?.id === net.id;
                                        return (
                                            <button
                                                key={net.id}
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    setEditVlanIdOverride(net.id);
                                                }}
                                                className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                                    selected
                                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                <span>{net.name}</span>
                                                {net.vlan !== null && (
                                                    <span className="font-mono text-[10px] opacity-75">
                                                        VLAN {net.vlan}
                                                    </span>
                                                )}
                                                {isCurrent && (
                                                    <span
                                                        className={`rounded px-1 py-0.5 text-[9.5px] font-bold ${
                                                            selected
                                                                ? "bg-black/20 text-current"
                                                                : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                        }`}
                                                    >
                                                        Current
                                                    </span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Advanced Physical Wi-Fi SSID / Saved Password (collapsed unless opened) */}
                        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-3">
                            <button
                                type="button"
                                onClick={() => setShowEditWifiMove((v) => !v)}
                                className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                <span className="flex items-center gap-1.5">
                                    <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Advanced: Physical Wi-Fi SSID &amp; Saved Password
                                </span>
                                {showEditWifiMove ? (
                                    <ChevronUp className="h-4 w-4 text-[var(--text-muted)]" />
                                ) : (
                                    <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
                                )}
                            </button>
                            {showEditWifiMove && (
                                <div className="mt-3 border-t border-[var(--border-subtle)]/60 pt-3">
                                    <LifxWifiTransferPanel
                                        targetBulb={initialBulb}
                                        allLifxResources={existingLifxResources}
                                        unifiSsids={unifiSsids}
                                        unifiNetworks={unifiNetworks}
                                        wifiMap={wifiMap}
                                        onMigrated={invalidateLighting}
                                    />
                                </div>
                            )}
                        </div>

                        {/* Apple Home Bridge Toggle (off by default to prevent duplicates!) */}
                        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 px-3 py-2.5">
                            <div className="min-w-0">
                                <div className="text-xs font-semibold text-[var(--text-primary)]">
                                    Bridge to Apple Home via Sentinel
                                </div>
                                <p className="text-[11px] text-[var(--text-muted)]">
                                    Leave off if already paired natively in Apple Home (avoids duplicates).
                                </p>
                            </div>
                            <IosSwitch
                                size="sm"
                                checked={isBridgedToAppleHome}
                                disabled={togglingHomeKit}
                                ariaLabel={`Bridge ${initialBulb.name} to Apple Home`}
                                onChange={(next) => void handleToggleHomeKitBridge(next)}
                            />
                        </div>

                        {/* Optional Matter QR Backup */}
                        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-3">
                            <button
                                type="button"
                                onClick={() => setShowEditQrScanner((v) => !v)}
                                className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-[var(--text-primary)]"
                            >
                                <span className="flex items-center gap-1.5">
                                    <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Matter QR Backup
                                    {editMatterCode && <Badge tone="ok">Saved</Badge>}
                                </span>
                                {showEditQrScanner ? (
                                    <ChevronUp className="h-4 w-4 text-[var(--text-muted)]" />
                                ) : (
                                    <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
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

                    <div className="flex gap-2 pt-1">
                        <Button
                            variant="ghost"
                            onClick={() => onOpenChange(false)}
                            className="min-h-[44px] flex-1 sm:flex-none"
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={savingEdit}
                            onClick={() => void handleSaveExistingEdit()}
                            className="min-h-[44px] flex-1"
                        >
                            <Save className="h-4 w-4" />
                            {savingEdit ? "Saving…" : "Save Changes"}
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="space-y-3.5">
                    {/* Clean Mobile 3-Segment Navigation (Scan Matter QR First!) */}
                    <div className="grid grid-cols-3 gap-1 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 p-1">
                        <button
                            type="button"
                            onClick={() => setActiveTab("qr")}
                            className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold transition ${
                                activeTab === "qr"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <QrCode className="h-3.5 w-3.5 shrink-0" />
                            <span>Scan QR</span>
                            {pendingFixtures.length > 0 ? (
                                <span className="rounded-full bg-black/20 px-1.5 py-0.5 text-[10px]">
                                    {pendingFixtures.length}
                                </span>
                            ) : (
                                scannedQrParsed?.valid && <Check className="h-3 w-3 shrink-0" />
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setActiveTab("discover");
                                if (!hasScanned && !scanning) {
                                    void runDiscovery();
                                }
                            }}
                            className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold transition ${
                                activeTab === "discover"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Radar className="h-3.5 w-3.5 shrink-0" />
                            <span>LAN Scan</span>
                            {newBulbs.length > 0 && (
                                <span className="rounded-full bg-black/20 px-1.5 py-0.5 text-[10px]">
                                    {newBulbs.length}
                                </span>
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab("wifi")}
                            className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold transition ${
                                activeTab === "wifi"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Wifi className="h-3.5 w-3.5 shrink-0" />
                            <span>Wi-Fi / IoT</span>
                        </button>
                    </div>

                    {/* ── TAB 1: MOBILE-CLEAN SCAN (NEW BULBS ONLY) ── */}
                    {activeTab === "discover" && (
                        <div className="space-y-3">
                            <div className="flex items-center gap-2">
                                <Button
                                    variant="secondary"
                                    disabled={scanning}
                                    onClick={() => void runDiscovery()}
                                    className="min-h-[42px] flex-1"
                                >
                                    <RefreshCw className={`h-4 w-4 ${scanning ? "animate-spin" : ""}`} />
                                    {scanning ? "Scanning Network…" : "Rescan LAN & IoT"}
                                </Button>
                                <button
                                    type="button"
                                    onClick={() => setShowNetworkOptions((v) => !v)}
                                    title="Custom IoT Subnet / IP"
                                    aria-label="Custom IoT Subnet or IP"
                                    className={`flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-xl border transition ${
                                        showNetworkOptions
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <SlidersHorizontal className="h-4 w-4" />
                                </button>
                            </div>

                            {showNetworkOptions && (
                                <div className="grid gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3 sm:grid-cols-2">
                                    <div>
                                        <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                            IoT Subnet (/24 CIDR)
                                        </label>
                                        <input
                                            value={extraSubnets}
                                            onChange={(e) => setExtraSubnets(e.target.value)}
                                            placeholder="192.168.20.0/24"
                                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[14px] sm:h-9 sm:text-xs"
                                        />
                                    </div>
                                    <div>
                                        <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                            Direct Bulb IP
                                        </label>
                                        <input
                                            value={extraIps}
                                            onChange={(e) => setExtraIps(e.target.value)}
                                            placeholder="192.168.20.41"
                                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[14px] sm:h-9 sm:text-xs"
                                        />
                                    </div>
                                </div>
                            )}

                            {discoverError && (
                                <div className="rounded-xl border border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/40 px-3 py-2 text-xs text-[var(--status-err)]">
                                    {discoverError}
                                </div>
                            )}

                            {scanning && newBulbs.length === 0 ? (
                                <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] py-9 text-center">
                                    <Radar className="h-7 w-7 animate-spin text-[var(--accent)]" />
                                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                                        Looking for new Wi-Fi bulbs…
                                    </div>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Scanning LAN + IoT subnets
                                    </p>
                                </div>
                            ) : newBulbs.length === 0 ? (
                                <div className="space-y-3 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/20 px-4 py-6 text-center">
                                    {alreadyAddedBulbs.length > 0 ? (
                                        <>
                                            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--status-ok-bg)] text-[var(--status-ok)]">
                                                <ShieldCheck className="h-6 w-6" />
                                            </div>
                                            <div>
                                                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                                    All caught up
                                                </div>
                                                <p className="mt-1 text-xs text-[var(--text-muted)]">
                                                    {alreadyAddedBulbs.length} Wi-Fi{" "}
                                                    {alreadyAddedBulbs.length === 1 ? "bulb is" : "bulbs are"}{" "}
                                                    already added &amp; bridged to Apple Home.
                                                </p>
                                            </div>
                                        </>
                                    ) : (
                                        <>
                                            <Lightbulb className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
                                            <div>
                                                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                                    No new Wi-Fi bulbs found
                                                </div>
                                                <p className="mt-1 text-xs text-[var(--text-muted)]">
                                                    Join a brand-new bulb to Wi-Fi without Apple Home in{" "}
                                                    <strong>Wi-Fi / IoT</strong>.
                                                </p>
                                            </div>
                                        </>
                                    )}
                                    <Button
                                        variant="primary"
                                        onClick={() => setActiveTab("wifi")}
                                        className="min-h-[42px] w-full"
                                    >
                                        <Wifi className="h-4 w-4" />
                                        {alreadyAddedBulbs.length > 0
                                            ? "Move Bulb to IoT / Add New Bulb"
                                            : "Join Brand-New Bulb to Wi-Fi"}
                                    </Button>
                                </div>
                            ) : (
                                <div className="max-h-[440px] space-y-3 overflow-y-auto pr-0.5">
                                    {newBulbs.map((bulb) => {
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
                                        const discWifi = resolveBulbWifiInfo(
                                            { serial: bulb.serial, ip: bulb.ip },
                                            wifiMap,
                                        );
                                        return (
                                            <div
                                                key={bulb.serial}
                                                className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-3.5"
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="flex min-w-0 items-center gap-2.5">
                                                        <span
                                                            className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25"
                                                            style={{ backgroundColor: swatch }}
                                                        />
                                                        <div className="min-w-0">
                                                            <div className="flex items-center gap-1.5">
                                                                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                    {bulb.model}
                                                                </span>
                                                                {discWifi && (
                                                                    <span
                                                                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                                                            discWifi.isIot
                                                                                ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                                        }`}
                                                                    >
                                                                        <Wifi className="h-2.5 w-2.5" />
                                                                        {discWifi.displayLabel}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                                {bulb.ip} · {bulb.serial.slice(-6)}
                                                            </div>
                                                        </div>
                                                    </div>
                                                    <Badge tone={bulb.on ? "ok" : "neutral"}>
                                                        {bulb.on ? `${bulb.brightness}%` : "Off"}
                                                    </Badge>
                                                </div>

                                                <div className="grid gap-2 sm:grid-cols-2">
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
                                                        placeholder="Bulb Name (e.g. Desk Lamp)"
                                                        className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                                                    />
                                                    <div className="relative">
                                                        <FolderPlus className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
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
                                                            placeholder="Room (e.g. Master)"
                                                            className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3 pl-8 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                                                        />
                                                    </div>
                                                </div>

                                                <div className="flex flex-wrap gap-1.5">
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
                                                                className={`min-h-[30px] cursor-pointer rounded-full border px-2.5 text-[11px] font-medium transition ${
                                                                    active
                                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[var(--text-muted)]"
                                                                }`}
                                                            >
                                                                {rm}
                                                            </button>
                                                        );
                                                    })}
                                                </div>

                                                <Button
                                                    variant="primary"
                                                    disabled={draft.saving}
                                                    onClick={() => void handleSaveBulb(bulb)}
                                                    className="min-h-[42px] w-full"
                                                >
                                                    <Save className="h-4 w-4" />
                                                    {draft.saving
                                                        ? "Adding…"
                                                        : "Add to Sentinel & Apple Home"}
                                                </Button>
                                            </div>
                                        );
                                    })}

                                    {newBulbs.length > 1 && (
                                        <Button
                                            variant="secondary"
                                            disabled={connectingAll}
                                            onClick={() => void handleAddAllNew()}
                                            className="min-h-[44px] w-full"
                                        >
                                            <Sparkles className="h-4 w-4" />
                                            {connectingAll
                                                ? "Adding All…"
                                                : `Add All ${newBulbs.length} New Bulbs`}
                                        </Button>
                                    )}
                                </div>
                            )}

                            {/* Quiet Collapsible Already-Added Strip (Hidden by default!) */}
                            {existingLifxResources.length > 0 && (
                                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 px-3 py-2.5">
                                    <button
                                        type="button"
                                        onClick={() => setShowAlreadyAdded((v) => !v)}
                                        className="flex w-full cursor-pointer items-center justify-between text-xs font-medium text-[var(--text-muted)]"
                                    >
                                        <span>Already in Sentinel ({existingLifxResources.length})</span>
                                        {showAlreadyAdded ? (
                                            <ChevronUp className="h-4 w-4" />
                                        ) : (
                                            <ChevronDown className="h-4 w-4" />
                                        )}
                                    </button>
                                    {showAlreadyAdded && (
                                        <div className="mt-2.5 space-y-1.5 border-t border-[var(--border-subtle)]/60 pt-2">
                                            {existingLifxResources.map((res) => {
                                                const resWifi = resolveBulbWifiInfo(
                                                    {
                                                        serial: getLightSerial(res),
                                                        ip: getLightIp(res),
                                                        metadata: (res.metadata ?? {}) as Record<
                                                            string,
                                                            unknown
                                                        >,
                                                        state:
                                                            typeof res.state === "object" &&
                                                            res.state !== null
                                                                ? (res.state as Record<string, unknown>)
                                                                : {},
                                                    },
                                                    wifiMap,
                                                );
                                                return (
                                                    <div
                                                        key={res.id}
                                                        className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)]/70 px-2.5 py-2"
                                                    >
                                                        <div className="min-w-0">
                                                            <div className="flex items-center gap-1.5">
                                                                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                    {res.name}
                                                                </span>
                                                                {resWifi && (
                                                                    <span
                                                                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                                                            resWifi.isIot
                                                                                ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                                        }`}
                                                                    >
                                                                        <Wifi className="h-2.5 w-2.5" />
                                                                        {resWifi.displayLabel}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                                {getLightIp(res) || "Connected"} · HomeKit
                                                            </div>
                                                        </div>
                                                        <Button
                                                            size="sm"
                                                            variant="secondary"
                                                            onClick={() => {
                                                                setSelectedWifiBulbId(res.id);
                                                                setActiveTab("wifi");
                                                            }}
                                                        >
                                                            <ArrowRightLeft className="h-3 w-3" />
                                                            {resWifi?.isIot ? "Wi-Fi" : "Move IoT"}
                                                        </Button>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {/* ── TAB 2: MOVE TO IoT / NEW BULB WI-FI ── */}
                    {activeTab === "wifi" && (
                        <LifxWifiTransferPanel
                            targetBulb={selectedWifiTarget}
                            allLifxResources={existingLifxResources}
                            unifiSsids={unifiSsids}
                            unifiNetworks={unifiNetworks}
                            wifiMap={wifiMap}
                            onSelectBulbId={setSelectedWifiBulbId}
                            onMigrated={() => {
                                invalidateLighting();
                                window.setTimeout(() => {
                                    void runDiscovery();
                                }, 8000);
                            }}
                        />
                    )}

                    {/* ── TAB 1: DIRECT MATTER / LIFX QR SCANNER + SAVE-BEFORE-INSTALL VAULT ── */}
                    {activeTab === "qr" && (
                        <div className="space-y-3">
                            {/* Saved Fixtures Waiting for Power (Scanned Before Mounting) */}
                            {pendingFixtures.length > 0 && (
                                <div className="space-y-2 rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/25 p-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                            <BookmarkCheck className="h-4 w-4 text-[var(--accent)]" />
                                            <span>Saved Before Install ({pendingFixtures.length})</span>
                                        </div>
                                        <span className="text-[10.5px] text-[var(--text-muted)]">
                                            Mount &amp; power on, then Connect
                                        </span>
                                    </div>
                                    <div className="space-y-2">
                                        {pendingFixtures.map((fixture) => {
                                            const isActive = activePendingId === fixture.id;
                                            return (
                                                <div
                                                    key={fixture.id}
                                                    className={`space-y-2 rounded-xl border p-2.5 transition ${
                                                        isActive
                                                            ? "border-[var(--accent)] bg-[var(--bg-surface)]"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90"
                                                    }`}
                                                >
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div className="min-w-0 flex-1">
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                    {fixture.fixture_name ||
                                                                        fixture.vendor_name ||
                                                                        "Saved Matter Fixture"}
                                                                </span>
                                                                {fixture.room_name && (
                                                                    <Badge tone="neutral">
                                                                        {fixture.room_name}
                                                                    </Badge>
                                                                )}
                                                                {fixture.target_network_name && (
                                                                    <Badge tone="ok">
                                                                        {fixture.target_network_name}
                                                                    </Badge>
                                                                )}
                                                            </div>
                                                            <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                                {fixture.manual_code || fixture.raw_code}
                                                            </div>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            aria-label="Remove saved fixture"
                                                            onClick={() =>
                                                                void handleRemovePendingFixture(fixture.id)
                                                            }
                                                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-err)]"
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </button>
                                                    </div>
                                                    <div className="flex flex-wrap gap-1.5">
                                                        <Button
                                                            size="sm"
                                                            variant={isActive ? "primary" : "secondary"}
                                                            onClick={() =>
                                                                handleActivatePendingFixture(fixture)
                                                            }
                                                            className="min-h-[34px] flex-1"
                                                        >
                                                            <Radar className="h-3.5 w-3.5" />
                                                            {isActive
                                                                ? "Listening for Power…"
                                                                : "It's Powered On · Connect"}
                                                        </Button>
                                                        <Button
                                                            size="sm"
                                                            variant="secondary"
                                                            onClick={() => {
                                                                const codeToCopy =
                                                                    fixture.manual_code || fixture.raw_code;
                                                                void navigator.clipboard
                                                                    .writeText(codeToCopy)
                                                                    .then(() =>
                                                                        toast.ok(
                                                                            `Copied ${codeToCopy} for Apple Home / Matter`,
                                                                        ),
                                                                    )
                                                                    .catch(() =>
                                                                        toast.err("Clipboard unavailable"),
                                                                    );
                                                            }}
                                                            title="Copy 11-digit setup code (for Apple Home pairing without climbing back up)"
                                                            className="min-h-[34px]"
                                                        >
                                                            <Copy className="h-3.5 w-3.5" />
                                                            Copy Code
                                                        </Button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            <QrCameraScanner
                                key={qrScannerKey}
                                initialCode={scannedQrRaw}
                                onDecoded={(raw, parsed) => {
                                    setActivePendingId(null);
                                    setScannedQrRaw(raw);
                                    setScannedQrParsed(parsed);
                                    void runDiscovery(true);
                                }}
                            />

                            {/* Save-for-Install card: remember QR before wiring/mounting an unpowered fixture */}
                            {scannedQrRaw && !activePendingFixture && (
                                <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
                                    <div>
                                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                                            Fixture not powered on yet? Save it first
                                        </div>
                                        <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                            Scan the sticker before mounting. Sentinel remembers the code,
                                            name, room, and IoT VLAN so you can connect once the breaker is
                                            back on.
                                        </p>
                                    </div>
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        <input
                                            value={pendingFixtureName}
                                            onChange={(e) => setPendingFixtureName(e.target.value)}
                                            placeholder="Fixture Name (e.g. Gym Ceiling)"
                                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                                        />
                                        <input
                                            value={pendingFixtureRoom}
                                            onChange={(e) => setPendingFixtureRoom(e.target.value)}
                                            placeholder="Room (e.g. Gym)"
                                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                                        />
                                    </div>
                                    {roomSuggestions.length > 0 && (
                                        <div className="flex flex-wrap gap-1">
                                            {roomSuggestions.slice(0, 8).map((rm) => (
                                                <button
                                                    key={rm}
                                                    type="button"
                                                    onClick={() => setPendingFixtureRoom(rm)}
                                                    className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition ${
                                                        pendingFixtureRoom.trim().toLowerCase() ===
                                                        rm.toLowerCase()
                                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    {rm}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                    {unifiNetworks.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                                                Target Wi-Fi:
                                            </span>
                                            {unifiNetworks.map((net) => (
                                                <button
                                                    key={net.id}
                                                    type="button"
                                                    onClick={() =>
                                                        setPendingTargetNetId(
                                                            effectivePendingNetId === net.id ? "" : net.id,
                                                        )
                                                    }
                                                    className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                                        effectivePendingNetId === net.id
                                                            ? "border-[var(--status-ok)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                                    }`}
                                                >
                                                    {net.name}
                                                    {net.vlan !== null ? ` (VLAN ${net.vlan})` : ""}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                    <Button
                                        variant="primary"
                                        disabled={savingPending}
                                        onClick={() => void handleSavePendingFixture()}
                                        className="min-h-[40px] w-full"
                                    >
                                        <BookmarkCheck className="h-4 w-4" />
                                        {savingPending ? "Saving…" : "Save for Install (Power Off OK)"}
                                    </Button>
                                </div>
                            )}

                            {/* Immediately surface any newly detected bulb right below the scanner */}
                            {newBulbs.length > 0 ? (
                                <div className="space-y-2.5 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/50 p-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-ok)]">
                                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                                            <span>
                                                Found {newBulbs.length} new{" "}
                                                {newBulbs.length === 1 ? "bulb" : "bulbs"} on your network
                                            </span>
                                        </div>
                                        {scannedQrRaw && <Badge tone="ok">QR Attached</Badge>}
                                    </div>
                                    {newBulbs.map((bulb) => {
                                        const draft = drafts[bulb.serial] ?? {
                                            name: bulb.label,
                                            room: bulb.group_label === "Unassigned" ? "" : bulb.group_label,
                                            attachScannedQr: Boolean(scannedQrRaw),
                                            saving: false,
                                            saved: false,
                                        };
                                        return (
                                            <div
                                                key={bulb.serial}
                                                className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 p-2.5"
                                            >
                                                <div className="flex items-center justify-between gap-2 text-xs">
                                                    <span className="font-semibold text-[var(--text-primary)]">
                                                        {bulb.model}
                                                    </span>
                                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                        {bulb.ip} · {bulb.serial.slice(-6)}
                                                    </span>
                                                </div>
                                                <div className="grid gap-2 sm:grid-cols-2">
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
                                                        placeholder="Bulb Name"
                                                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                                                    />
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
                                                        placeholder="Room (e.g. Master)"
                                                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                                                    />
                                                </div>
                                                <Button
                                                    variant="primary"
                                                    disabled={draft.saving}
                                                    onClick={() => void handleSaveBulb(bulb)}
                                                    className="min-h-[40px] w-full"
                                                >
                                                    <Save className="h-4 w-4" />
                                                    {draft.saving ? "Adding…" : "Add Light to Sentinel"}
                                                </Button>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                                            <Radar
                                                className={`h-4 w-4 text-[var(--accent)] ${
                                                    liveListening || scanning ? "animate-spin" : ""
                                                }`}
                                            />
                                            <span>
                                                {liveListening
                                                    ? "Listening on LAN & IoT for this light…"
                                                    : "Direct Setup (No Apple Home Required)"}
                                            </span>
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            disabled={scanning}
                                            onClick={() => void runDiscovery()}
                                        >
                                            <RefreshCw
                                                className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`}
                                            />
                                            Scan Now
                                        </Button>
                                    </div>
                                    <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                        If this is a brand-new LIFX bulb not on Wi-Fi yet, join it directly
                                        onto your IoT Wi-Fi using SoftAP — no Apple Home or cloud account
                                        needed. The moment it connects, it appears here automatically.
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => {
                                            setSelectedWifiBulbId("__new__");
                                            setActiveTab("wifi");
                                        }}
                                        className="min-h-[38px] w-full"
                                    >
                                        <Wifi className="h-3.5 w-3.5" />
                                        Join Brand-New Bulb to IoT Wi-Fi (Direct SoftAP)
                                    </Button>
                                    <p className="text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                                        Note: Web browsers on iPhone cannot access Bluetooth directly for
                                        Matter-over-BLE commissioning; LIFX bulbs join Wi-Fi locally via
                                        SoftAP without Apple Home.
                                    </p>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}
        </ModalDialog>
    );
}
