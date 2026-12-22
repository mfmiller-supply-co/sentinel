import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowLeft,
    Bluetooth,
    BookmarkCheck,
    Check,
    CheckCircle2,
    Copy,
    Eye,
    EyeOff,
    Loader2,
    QrCode,
    Radar,
    RefreshCw,
    ShieldCheck,
    Trash2,
    Wifi,
    XCircle,
} from "lucide-react";
import { api, type MatterCommissionJob, type ParsedMatterQr, type Resource } from "../api/client";
import { extractUniFiNetworks } from "../lib/lightNetwork";
import {
    isWebBluetoothSupported,
    startBrowserMatterBleBridge,
    type BrowserBleBridgeSession,
} from "../lib/matterWebBluetooth";
import { hapticTap } from "../pwa/nativeCapabilities";
import { QrCameraScanner } from "./LifxSetupModal";
import { toast } from "../store/toastStore";
import { Badge, Button, ModalDialog } from "./ui";

const PENDING_MATTER_PREF_KEY = "pending_matter_fixtures";
const PENDING_MATTER_LS_KEY = "sentinel.pending_matter_fixtures.v1";

const PRESET_ROOMS = [
    "Living Room",
    "Kitchen",
    "Bedroom",
    "Master",
    "Gym",
    "Office",
    "Dining Room",
    "Hallway",
    "Porch",
    "Garage",
];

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

function readLocalPending(): PendingMatterFixture[] {
    try {
        const raw = window.localStorage.getItem(PENDING_MATTER_LS_KEY);
        return raw ? sanitizePendingFixtures(JSON.parse(raw)) : [];
    } catch {
        return [];
    }
}

function writeLocalPending(items: PendingMatterFixture[]) {
    try {
        window.localStorage.setItem(PENDING_MATTER_LS_KEY, JSON.stringify(items));
    } catch {
        // ignore quota errors
    }
}

type WizardStep = "scan" | "details" | "commissioning";

const COMMISSION_STAGES: Array<{ id: string; label: string; pct: number }> = [
    { id: "decoding", label: "Verify Matter setup code", pct: 15 },
    { id: "waiting_ble", label: "Connect via Bluetooth / LAN", pct: 35 },
    { id: "commissioning", label: "Authenticate & push IoT Wi-Fi", pct: 60 },
    { id: "syncing", label: "Join Sentinel fabric & assign room", pct: 85 },
    { id: "completed", label: "Light ready in Sentinel", pct: 100 },
];

function stageIndex(step: string): number {
    switch (step) {
        case "decoding":
            return 0;
        case "waiting_ble":
            return 1;
        case "commissioning":
        case "joining_wifi":
            return 2;
        case "syncing":
            return 3;
        case "completed":
            return 4;
        default:
            return 0;
    }
}

export function MatterCommissionModal({
    open,
    onOpenChange,
    existingRooms,
    allResources = [],
    onOpenLanTools,
    onCommissioned,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    existingRooms: string[];
    allResources?: Resource[];
    onOpenLanTools?: () => void;
    onCommissioned?: () => void;
}) {
    const qc = useQueryClient();
    const unifiNetworks = useMemo(() => extractUniFiNetworks(allResources), [allResources]);
    const defaultIotNet = useMemo(() => unifiNetworks.find((n) => n.isIot) ?? null, [unifiNetworks]);
    const roomSuggestions = useMemo(() => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const r of [...existingRooms, ...PRESET_ROOMS]) {
            const t = r.trim();
            if (!t) continue;
            const k = t.toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k);
            out.push(t);
        }
        return out;
    }, [existingRooms]);

    const { data: matterStatus, refetch: refetchMatterStatus } = useQuery({
        queryKey: ["matter-status"],
        queryFn: api.getMatterStatus,
        enabled: open,
        refetchInterval: open ? 6000 : false,
        staleTime: 3000,
    });

    const [step, setStep] = useState<WizardStep>("scan");
    const [scannerKey, setScannerKey] = useState(0);
    const [rawCode, setRawCode] = useState("");
    const [parsedQr, setParsedQr] = useState<ParsedMatterQr | null>(null);

    const [deviceName, setDeviceName] = useState("");
    const [roomName, setRoomName] = useState("");
    const [selectedVlanOverride, setSelectedVlanOverride] = useState<string | null>(null);
    const effectiveVlanId = selectedVlanOverride ?? matterStatus?.default_vlan_id ?? defaultIotNet?.id ?? "";

    // Wi-Fi credentials editor (saved encrypted once in Sentinel)
    const [editingWifi, setEditingWifi] = useState(false);
    const [wifiSsid, setWifiSsid] = useState("");
    const [wifiPassword, setWifiPassword] = useState("");
    const [showWifiPass, setShowWifiPass] = useState(false);
    const [savingWifi, setSavingWifi] = useState(false);

    // Saved-before-install vault
    const [pendingFixtures, setPendingFixtures] = useState<PendingMatterFixture[]>(() => readLocalPending());
    const [activePendingId, setActivePendingId] = useState<string | null>(null);
    const [savingPending, setSavingPending] = useState(false);

    // Live commissioning job state
    const [job, setJob] = useState<MatterCommissionJob | null>(null);
    const [bleBanner, setBleBanner] = useState<string | null>(null);
    const [startingCommission, setStartingCommission] = useState(false);
    const [showControllerHelp, setShowControllerHelp] = useState(false);
    const bleSessionRef = useRef<BrowserBleBridgeSession | null>(null);

    const webBtAvailable = useMemo(() => isWebBluetoothSupported(), []);
    const activeBridges = matterStatus?.ble_bridges ?? [];
    const hasServerBleBridge = activeBridges.length > 0;
    const savedSsid = matterStatus?.wifi_ssid ?? "";
    const hasSavedWifi = Boolean(savedSsid && matterStatus?.has_wifi_password);

    const closeBleSession = useCallback(() => {
        if (bleSessionRef.current) {
            bleSessionRef.current.close();
            bleSessionRef.current = null;
        }
    }, []);

    useEffect(() => {
        if (!open) {
            closeBleSession();
        }
        return () => {
            closeBleSession();
        };
    }, [closeBleSession, open]);

    // Hydrate saved-before-install vault from Sentinel server preferences
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        void api
            .getPreference(PENDING_MATTER_PREF_KEY)
            .then((resp) => {
                if (cancelled) return;
                const val =
                    resp && typeof resp === "object" && "value" in resp
                        ? (resp as { value?: unknown }).value
                        : resp;
                const items = sanitizePendingFixtures(val);
                if (items.length > 0) {
                    setPendingFixtures(items);
                    writeLocalPending(items);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [open]);

    const persistPending = useCallback(async (next: PendingMatterFixture[]) => {
        setPendingFixtures(next);
        writeLocalPending(next);
        try {
            await api.putPreference(PENDING_MATTER_PREF_KEY, next);
        } catch {
            // local mirror preserves saved codes even if offline
        }
    }, []);

    // Poll active commissioning job until completed/failed
    const activeJobId = job && !job.done ? job.job_id : null;
    useEffect(() => {
        if (!activeJobId) return;
        let cancelled = false;
        const timer = window.setInterval(() => {
            void api
                .getMatterCommissionJob(activeJobId)
                .then((next) => {
                    if (cancelled) return;
                    setJob(next);
                    if (next.done) {
                        closeBleSession();
                        if (next.step === "completed") {
                            hapticTap("success");
                            void qc.invalidateQueries({ queryKey: ["resources"] });
                            void qc.invalidateQueries({ queryKey: ["integrations"] });
                            void qc.invalidateQueries({ queryKey: ["matter-status"] });
                            onCommissioned?.();
                            if (activePendingId) {
                                const remaining = pendingFixtures.filter((f) => f.id !== activePendingId);
                                setActivePendingId(null);
                                void persistPending(remaining);
                            }
                        }
                    }
                })
                .catch(() => {});
        }, 1100);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [activeJobId, activePendingId, closeBleSession, onCommissioned, pendingFixtures, persistPending, qc]);

    const resetForAnother = () => {
        closeBleSession();
        setStep("scan");
        setRawCode("");
        setParsedQr(null);
        setDeviceName("");
        setRoomName("");
        setActivePendingId(null);
        setJob(null);
        setBleBanner(null);
        setScannerKey((k) => k + 1);
    };

    const handleSaveWifi = async () => {
        const cleanSsid = (wifiSsid || savedSsid).trim();
        if (!cleanSsid) {
            toast.err("Enter your IoT Wi-Fi network name (SSID)");
            return;
        }
        setSavingWifi(true);
        try {
            const targetNet = unifiNetworks.find((n) => n.id === effectiveVlanId) ?? null;
            await api.saveMatterWifiCredentials({
                wifi_ssid: cleanSsid,
                wifi_password: wifiPassword || undefined,
                default_vlan_id: targetNet?.id,
                default_vlan_name: targetNet?.name,
            });
            setWifiPassword("");
            setEditingWifi(false);
            toast.ok(`Saved "${cleanSsid}" credentials for Matter commissioning`);
            await refetchMatterStatus();
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to save Wi-Fi credentials");
        } finally {
            setSavingWifi(false);
        }
    };

    const handleSaveForInstall = async () => {
        const clean = rawCode.trim();
        if (!clean) {
            toast.err("Scan or enter a Matter QR code first");
            return;
        }
        setSavingPending(true);
        try {
            const targetNet = unifiNetworks.find((n) => n.id === effectiveVlanId) ?? null;
            const entry: PendingMatterFixture = {
                id: `mf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                raw_code: clean,
                manual_code: parsedQr?.formatted_manual_code ?? null,
                vendor_name: parsedQr?.vendor_name ?? null,
                fixture_name: deviceName.trim(),
                room_name: roomName.trim(),
                target_network_id: targetNet?.id ?? null,
                target_network_name: targetNet?.name ?? null,
                saved_at: new Date().toISOString(),
            };
            const deduped = pendingFixtures.filter((f) => f.raw_code !== clean);
            await persistPending([entry, ...deduped]);
            hapticTap("success");
            toast.ok(
                entry.fixture_name
                    ? `Saved "${entry.fixture_name}" — wire & power it on, then tap Connect!`
                    : "Saved Matter code — wire & power on the fixture, then tap Connect!",
            );
            resetForAnother();
        } finally {
            setSavingPending(false);
        }
    };

    const handleSelectSavedFixture = (fixture: PendingMatterFixture) => {
        setActivePendingId(fixture.id);
        setRawCode(fixture.raw_code);
        setParsedQr({
            valid: true,
            raw: fixture.raw_code,
            kind: fixture.raw_code.toUpperCase().startsWith("MT:") ? "matter_qr" : "matter_manual_code",
            vendor_name: fixture.vendor_name,
            formatted_manual_code: fixture.manual_code,
            notes: "Loaded from Saved Before Install vault.",
        });
        setDeviceName(fixture.fixture_name);
        setRoomName(fixture.room_name);
        if (fixture.target_network_id) {
            setSelectedVlanOverride(fixture.target_network_id);
        }
        setStep("details");
    };

    const handleStartCommission = async (mode: "browser_ble" | "server_ble" | "on_network") => {
        const cleanCode = rawCode.trim();
        if (!cleanCode) {
            toast.err("Scan or enter a Matter setup code first");
            return;
        }
        if (!matterStatus?.controller_online) {
            setShowControllerHelp(true);
            toast.err("Start sentinel-matter on vulcan first");
            return;
        }

        const effectiveSsid = (wifiSsid || savedSsid).trim();
        if (mode !== "on_network" && !effectiveSsid) {
            setEditingWifi(true);
            toast.err("Save your IoT Wi-Fi SSID & password first so Matter can join the bulb");
            return;
        }

        setStartingCommission(true);
        setBleBanner(null);

        try {
            if (mode === "browser_ble") {
                const session = await startBrowserMatterBleBridge({
                    onStatus: (m) => setBleBanner(m),
                    onClosed: () => {
                        bleSessionRef.current = null;
                    },
                });
                bleSessionRef.current = session;
                setBleBanner(`Bluetooth linked: ${session.deviceName}`);
            }

            const targetNet = unifiNetworks.find((n) => n.id === effectiveVlanId) ?? null;
            const started = await api.startMatterCommission({
                pairing_code: cleanCode,
                name: deviceName.trim() || undefined,
                room_name: roomName.trim() || undefined,
                wifi_ssid: effectiveSsid || undefined,
                wifi_password: wifiPassword || undefined,
                target_network_id: targetNet?.id,
                target_network_name: targetNet?.name,
                prefer_ble: mode !== "on_network",
            });
            setJob(started);
            setStep("commissioning");
        } catch (err) {
            closeBleSession();
            toast.err(err instanceof Error ? err.message : "Could not start Matter commissioning");
        } finally {
            setStartingCommission(false);
        }
    };

    const curStageIdx = job ? stageIndex(job.step) : 0;

    return (
        <ModalDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Add Light · Matter"
            description="Scan the Matter QR code and let Sentinel handle Wi-Fi, room placement, and live control."
            size="lg"
        >
            <div className="space-y-4">
                {/* Compact Step Progress Header + Live Controller Status */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                        {(
                            [
                                ["scan", "1. Scan"],
                                ["details", "2. Room & Wi-Fi"],
                                ["commissioning", "3. Connect"],
                            ] as const
                        ).map(([id, label], idx) => {
                            const active = step === id;
                            const passed =
                                (step === "details" && idx === 0) || (step === "commissioning" && idx < 2);
                            return (
                                <span
                                    key={id}
                                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] transition ${
                                        active
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : passed
                                              ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                              : "text-[var(--text-muted)]"
                                    }`}
                                >
                                    {passed && <Check className="h-3 w-3" />}
                                    {label}
                                </span>
                            );
                        })}
                    </div>

                    <button
                        type="button"
                        onClick={() => setShowControllerHelp((v) => !v)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/50"
                    >
                        <span
                            className={`h-2 w-2 rounded-full ${
                                matterStatus?.controller_online
                                    ? "bg-[var(--status-ok)]"
                                    : "bg-[var(--status-warn)]"
                            }`}
                        />
                        {matterStatus?.controller_online
                            ? hasServerBleBridge
                                ? `Matter Ready · ${activeBridges.length} BLE`
                                : "Matter Ready"
                            : "Controller Setup"}
                    </button>
                </div>

                {/* Collapsible Matter Controller & ESP32 BLE Proxy Setup Card */}
                {(showControllerHelp || (matterStatus && !matterStatus.controller_online)) && (
                    <div className="space-y-2 rounded-2xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/25 p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--text-primary)]">
                                {matterStatus?.controller_online
                                    ? "Matter Controller & Bluetooth Bridges"
                                    : "Enable Sentinel Matter Controller on vulcan"}
                            </span>
                            <Button size="sm" variant="secondary" onClick={() => void refetchMatterStatus()}>
                                <RefreshCw className="h-3 w-3" /> Check
                            </Button>
                        </div>
                        {!matterStatus?.controller_online ? (
                            <>
                                <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                    Run this once on <code className="font-mono">vulcan</code> to start the
                                    local Matter 1.4 controller sidecar (
                                    <code className="font-mono">127.0.0.1:5580</code>):
                                </p>
                                <div className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-[11px] text-[var(--text-primary)]">
                                    <span className="min-w-0 flex-1 truncate">
                                        bash deploy/install-matter.sh
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            void navigator.clipboard
                                                .writeText("bash deploy/install-matter.sh")
                                                .then(() => toast.ok("Copied install command"));
                                        }}
                                        className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--accent)]"
                                        title="Copy command"
                                    >
                                        <Copy className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </>
                        ) : (
                            <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                Controller online ({matterStatus.node_count} paired Matter{" "}
                                {matterStatus.node_count === 1 ? "device" : "devices"}).{" "}
                                {hasServerBleBridge
                                    ? `Connected BLE bridges: ${activeBridges.map((b) => b.label).join(", ")}.`
                                    : "No always-on BLE proxy connected yet — use Chrome on Mac/Android for browser Bluetooth, or plug in a $6 ESP32 BLE Proxy to commission straight from iPhone Safari."}
                            </p>
                        )}
                    </div>
                )}

                {/* ── STEP 1: SCAN MATTER QR OR PICK SAVED-BEFORE-INSTALL FIXTURE ── */}
                {step === "scan" && (
                    <div className="space-y-3.5">
                        {pendingFixtures.length > 0 && (
                            <div className="space-y-2 rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/20 p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                        <BookmarkCheck className="h-4 w-4 text-[var(--accent)]" />
                                        <span>Saved Before Install ({pendingFixtures.length})</span>
                                    </div>
                                    <span className="text-[10.5px] text-[var(--text-muted)]">
                                        Power on fixture, then tap Connect
                                    </span>
                                </div>
                                <div className="space-y-2">
                                    {pendingFixtures.map((fixture) => (
                                        <div
                                            key={fixture.id}
                                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 px-3 py-2"
                                        >
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                        {fixture.fixture_name ||
                                                            fixture.vendor_name ||
                                                            "Saved Matter Light"}
                                                    </span>
                                                    {fixture.room_name && (
                                                        <Badge tone="neutral">{fixture.room_name}</Badge>
                                                    )}
                                                    {fixture.target_network_name && (
                                                        <Badge tone="ok">{fixture.target_network_name}</Badge>
                                                    )}
                                                </div>
                                                <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                    {fixture.manual_code || fixture.raw_code}
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                <Button
                                                    size="sm"
                                                    variant="primary"
                                                    onClick={() => handleSelectSavedFixture(fixture)}
                                                >
                                                    Connect
                                                </Button>
                                                <button
                                                    type="button"
                                                    aria-label="Remove saved fixture"
                                                    onClick={() => {
                                                        const next = pendingFixtures.filter(
                                                            (f) => f.id !== fixture.id,
                                                        );
                                                        void persistPending(next);
                                                    }}
                                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-err)]"
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" />
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        <QrCameraScanner
                            key={scannerKey}
                            initialCode={rawCode}
                            onDecoded={(raw, parsed) => {
                                setActivePendingId(null);
                                setRawCode(raw);
                                setParsedQr(parsed);
                                setStep("details");
                            }}
                        />

                        {onOpenLanTools && (
                            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-xs">
                                <span className="text-[var(--text-muted)]">
                                    Light already joined to Wi-Fi?
                                </span>
                                <button
                                    type="button"
                                    onClick={onOpenLanTools}
                                    className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
                                >
                                    <Radar className="h-3.5 w-3.5" />
                                    Scan LAN / Move VLAN
                                </button>
                            </div>
                        )}
                    </div>
                )}

                {/* ── STEP 2: NAME, ROOM, IOT WI-FI & COMMISSION ACTION ── */}
                {step === "details" && (
                    <div className="space-y-4">
                        <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/25 px-3 py-2.5">
                            <div className="flex min-w-0 items-center gap-2">
                                <QrCode className="h-4 w-4 shrink-0 text-[var(--status-ok)]" />
                                <div className="min-w-0">
                                    <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                        {parsedQr?.vendor_name
                                            ? `${parsedQr.vendor_name} Matter Code Ready`
                                            : "Matter Setup Code Ready"}
                                    </div>
                                    <div className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                                        {parsedQr?.formatted_manual_code || rawCode}
                                    </div>
                                </div>
                            </div>
                            <Button size="sm" variant="secondary" onClick={() => setStep("scan")}>
                                <ArrowLeft className="h-3.5 w-3.5" /> Rescan
                            </Button>
                        </div>

                        {/* Name & Room */}
                        <div className="space-y-2.5">
                            <div className="grid gap-2.5 sm:grid-cols-2">
                                <div>
                                    <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
                                        Light Name
                                    </label>
                                    <input
                                        value={deviceName}
                                        onChange={(e) => setDeviceName(e.target.value)}
                                        placeholder="e.g. Gym Ceiling Light"
                                        className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
                                        Room
                                    </label>
                                    <input
                                        value={roomName}
                                        onChange={(e) => setRoomName(e.target.value)}
                                        placeholder="e.g. Gym"
                                        className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                                    />
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {roomSuggestions.slice(0, 10).map((rm) => (
                                    <button
                                        key={rm}
                                        type="button"
                                        onClick={() => setRoomName(rm)}
                                        className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                                            roomName.trim().toLowerCase() === rm.toLowerCase()
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {rm}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* IoT Wi-Fi Credentials (Saved Once, Encrypted) */}
                        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                                    <Wifi className="h-4 w-4 text-[var(--accent)]" />
                                    <span>
                                        Wi-Fi for New Lights:{" "}
                                        <span className="font-mono">{savedSsid || "Not saved yet"}</span>
                                    </span>
                                    {hasSavedWifi && <Badge tone="ok">Saved</Badge>}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (!editingWifi && savedSsid) setWifiSsid(savedSsid);
                                        setEditingWifi((v) => !v);
                                    }}
                                    className="cursor-pointer text-xs font-semibold text-[var(--accent)] hover:underline"
                                >
                                    {editingWifi ? "Close" : hasSavedWifi ? "Change" : "Set Wi-Fi"}
                                </button>
                            </div>

                            {(editingWifi || !hasSavedWifi) && (
                                <div className="space-y-2 pt-1">
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        <input
                                            value={wifiSsid}
                                            onChange={(e) => setWifiSsid(e.target.value)}
                                            placeholder="IoT Wi-Fi SSID (2.4 GHz)"
                                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                        />
                                        <div className="flex gap-1.5">
                                            <input
                                                type={showWifiPass ? "text" : "password"}
                                                value={wifiPassword}
                                                onChange={(e) => setWifiPassword(e.target.value)}
                                                placeholder="Wi-Fi Password"
                                                className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => setShowWifiPass((v) => !v)}
                                                className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                            >
                                                {showWifiPass ? (
                                                    <EyeOff className="h-4 w-4" />
                                                ) : (
                                                    <Eye className="h-4 w-4" />
                                                )}
                                            </button>
                                        </div>
                                    </div>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={savingWifi || !(wifiSsid || savedSsid).trim()}
                                        onClick={() => void handleSaveWifi()}
                                    >
                                        <ShieldCheck className="h-3.5 w-3.5" />
                                        {savingWifi ? "Saving…" : "Save Encrypted Wi-Fi"}
                                    </Button>
                                </div>
                            )}

                            {unifiNetworks.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                                        UniFi VLAN:
                                    </span>
                                    {unifiNetworks.map((net) => (
                                        <button
                                            key={net.id}
                                            type="button"
                                            onClick={() =>
                                                setSelectedVlanOverride(
                                                    effectiveVlanId === net.id ? "" : net.id,
                                                )
                                            }
                                            className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                                effectiveVlanId === net.id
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
                        </div>

                        {/* Primary Actions: Commission Now vs Save Before Mounting */}
                        <div className="space-y-2">
                            {hasServerBleBridge ? (
                                <Button
                                    variant="primary"
                                    disabled={startingCommission}
                                    onClick={() => void handleStartCommission("server_ble")}
                                    className="min-h-[46px] w-full"
                                >
                                    <Bluetooth className="h-4 w-4" />
                                    {startingCommission
                                        ? "Starting Matter Commissioning…"
                                        : "Commission & Add Light"}
                                </Button>
                            ) : webBtAvailable ? (
                                <Button
                                    variant="primary"
                                    disabled={startingCommission}
                                    onClick={() => void handleStartCommission("browser_ble")}
                                    className="min-h-[46px] w-full"
                                >
                                    <Bluetooth className="h-4 w-4" />
                                    {startingCommission
                                        ? "Connecting Bluetooth…"
                                        : "Commission with Browser Bluetooth"}
                                </Button>
                            ) : (
                                <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 p-3 text-xs">
                                    <div className="font-semibold text-[var(--text-primary)]">
                                        Bluetooth bridge needed for brand-new Matter lights on iOS Safari
                                    </div>
                                    <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                        Save this fixture below while it&apos;s unpowered, mount &amp; power
                                        it on, then commission from <strong>Chrome on your Mac</strong>{" "}
                                        (instant Web Bluetooth) or plug in a{" "}
                                        <strong>$6 ESP32 BLE Proxy</strong> so your iPhone PWA can commission
                                        directly from any room.
                                    </p>
                                </div>
                            )}

                            <div className="grid gap-2 sm:grid-cols-2">
                                <Button
                                    variant="secondary"
                                    disabled={savingPending}
                                    onClick={() => void handleSaveForInstall()}
                                    className="min-h-[42px]"
                                >
                                    <BookmarkCheck className="h-4 w-4" />
                                    {savingPending ? "Saving…" : "Save Before Install (Power Off)"}
                                </Button>
                                <Button
                                    variant="secondary"
                                    disabled={startingCommission}
                                    onClick={() => void handleStartCommission("on_network")}
                                    className="min-h-[42px]"
                                >
                                    <Wifi className="h-4 w-4" />
                                    Pair Already on Wi-Fi
                                </Button>
                            </div>
                        </div>
                    </div>
                )}

                {/* ── STEP 3: LIVE COMMISSIONING PROGRESS ── */}
                {step === "commissioning" && (
                    <div className="space-y-4">
                        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 p-4">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                                    {job?.step === "completed" ? (
                                        <CheckCircle2 className="h-5 w-5 text-[var(--status-ok)]" />
                                    ) : job?.step === "failed" ? (
                                        <XCircle className="h-5 w-5 text-[var(--status-err)]" />
                                    ) : (
                                        <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
                                    )}
                                    <span>
                                        {job?.step === "completed"
                                            ? `${deviceName.trim() || "Light"} is Ready!`
                                            : job?.step === "failed"
                                              ? "Commissioning Failed"
                                              : job?.message || "Commissioning Matter light…"}
                                    </span>
                                </div>
                                <span className="font-mono text-xs font-semibold text-[var(--text-muted)]">
                                    {job?.progress_pct ?? 10}%
                                </span>
                            </div>

                            {/* Progress Bar */}
                            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                                <div
                                    className={`h-full rounded-full transition-all duration-500 ${
                                        job?.step === "failed"
                                            ? "bg-[var(--status-err)]"
                                            : job?.step === "completed"
                                              ? "bg-[var(--status-ok)]"
                                              : "bg-[var(--accent)]"
                                    }`}
                                    style={{ width: `${Math.max(8, job?.progress_pct ?? 12)}%` }}
                                />
                            </div>

                            {bleBanner && (
                                <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
                                    <Bluetooth className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>{bleBanner}</span>
                                </div>
                            )}

                            {/* Step Checklist */}
                            <div className="space-y-1.5 pt-1">
                                {COMMISSION_STAGES.map((stage, idx) => {
                                    const done =
                                        job?.step === "completed" ||
                                        (job?.step !== "failed" && idx < curStageIdx);
                                    const active = job && !job.done && idx === curStageIdx;
                                    return (
                                        <div
                                            key={stage.id}
                                            className={`flex items-center gap-2 text-xs ${
                                                done
                                                    ? "text-[var(--status-ok)]"
                                                    : active
                                                      ? "font-semibold text-[var(--text-primary)]"
                                                      : "text-[var(--text-muted)]"
                                            }`}
                                        >
                                            {done ? (
                                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                            ) : active ? (
                                                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                                            ) : (
                                                <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-current opacity-40" />
                                            )}
                                            <span>{stage.label}</span>
                                        </div>
                                    );
                                })}
                            </div>

                            {job?.error && (
                                <div className="rounded-xl border border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/30 px-3 py-2 text-xs text-[var(--status-err)]">
                                    {job.error}
                                </div>
                            )}
                        </div>

                        <div className="flex gap-2">
                            {job?.step === "completed" ? (
                                <>
                                    <Button
                                        variant="secondary"
                                        onClick={resetForAnother}
                                        className="min-h-[42px] flex-1"
                                    >
                                        Add Another Light
                                    </Button>
                                    <Button
                                        variant="primary"
                                        onClick={() => onOpenChange(false)}
                                        className="min-h-[42px] flex-1"
                                    >
                                        Done
                                    </Button>
                                </>
                            ) : (
                                <>
                                    <Button
                                        variant="secondary"
                                        onClick={() => {
                                            closeBleSession();
                                            setStep("details");
                                        }}
                                        className="min-h-[42px] flex-1"
                                    >
                                        <ArrowLeft className="h-4 w-4" /> Back
                                    </Button>
                                    <Button
                                        variant="primary"
                                        disabled={!job?.done}
                                        onClick={() => onOpenChange(false)}
                                        className="min-h-[42px] flex-1"
                                    >
                                        Close
                                    </Button>
                                </>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </ModalDialog>
    );
}
