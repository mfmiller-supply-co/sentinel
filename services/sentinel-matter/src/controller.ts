import { Environment, Millis, StorageService } from "@matter/main";
import {
    BasicInformation,
    ColorControl,
    GeneralCommissioning,
    Identify,
    LevelControl,
    OnOff,
} from "@matter/main/clusters";
import { Ble, CommissionableDeviceIdentifiers } from "@matter/main/protocol";
import {
    ManualPairingCodeCodec,
    NodeId,
    QrPairingCodeCodec,
    VendorId,
} from "@matter/main/types";
import { CommissioningController } from "@project-chip/matter.js";
import type { PairedNode } from "@project-chip/matter.js/device";
import { WsBleBridgeHub } from "./wsBleBridge.js";

export interface MatterNodeSummary {
    node_id: string;
    name: string;
    vendor_name: string | null;
    vendor_id: number | null;
    product_name: string | null;
    product_id: number | null;
    serial_number: string | null;
    firmware_version: string | null;
    kind: "light" | "outlet" | "switch";
    reachable: boolean;
    on: boolean;
    brightness: number | null;
    color_temp_k: number | null;
    hue: number | null;
    saturation: number | null;
    supports_dimming: boolean;
    supports_color_temp: boolean;
    supports_color: boolean;
    endpoint_id: number;
}

export interface DecodedMatterCode {
    raw: string;
    kind: "qr" | "manual";
    passcode: number;
    longDiscriminator?: number;
    shortDiscriminator?: number;
    vendorId?: number;
    productId?: number;
    supportsBle: boolean;
    supportsOnNetwork: boolean;
}

export interface CommissionRequest {
    pairing_code: string;
    wifi_ssid?: string;
    wifi_password?: string;
    name?: string;
    room_name?: string;
    prefer_ble?: boolean;
}

export interface CommissionProgressEvent {
    job_id: string;
    step:
        | "decoding"
        | "waiting_ble"
        | "commissioning"
        | "joining_wifi"
        | "syncing"
        | "completed"
        | "failed";
    progress_pct: number;
    message: string;
    done: boolean;
    error?: string | null;
    node_id?: string | null;
    node?: MatterNodeSummary | null;
    updated_at: string;
}

export function decodeMatterPairingCode(rawInput: string): DecodedMatterCode {
    const raw = rawInput.trim();
    if (!raw) {
        throw new Error("Matter pairing code is required");
    }
    if (raw.toUpperCase().startsWith("MT:")) {
        const decodedList = QrPairingCodeCodec.decode(raw.toUpperCase());
        const first = decodedList[0];
        if (!first) {
            throw new Error("Invalid Matter QR payload");
        }
        const caps = first.discoveryCapabilities ?? 0;
        const supportsBle = (caps & 0x02) !== 0 || caps === 0;
        const supportsOnNetwork = (caps & 0x04) !== 0;
        return {
            raw,
            kind: "qr",
            passcode: first.passcode,
            longDiscriminator: first.discriminator,
            vendorId: first.vendorId,
            productId: first.productId,
            supportsBle,
            supportsOnNetwork,
        };
    }

    const digitsOnly = raw.replace(/[^0-9]/g, "");
    if (digitsOnly.length === 11 || digitsOnly.length === 21) {
        const decoded = ManualPairingCodeCodec.decode(digitsOnly);
        return {
            raw,
            kind: "manual",
            passcode: decoded.passcode,
            shortDiscriminator: decoded.shortDiscriminator,
            vendorId: decoded.vendorId,
            productId: decoded.productId,
            supportsBle: true,
            supportsOnNetwork: true,
        };
    }

    throw new Error("Expected a Matter QR payload (MT:...) or an 11/21-digit manual setup code");
}

function miredsToKelvin(mireds: number): number {
    if (!Number.isFinite(mireds) || mireds <= 0) return 3000;
    return Math.max(1500, Math.min(9000, Math.round(1_000_000 / mireds)));
}

function kelvinToMireds(kelvin: number): number {
    const clamped = Math.max(1500, Math.min(9000, kelvin));
    return Math.max(111, Math.min(667, Math.round(1_000_000 / clamped)));
}

export class SentinelMatterController {
    readonly bleHub: WsBleBridgeHub;
    private readonly storageDir: string;
    private controller: CommissioningController | null = null;
    private ready = false;
    private readonly jobs = new Map<string, CommissionProgressEvent>();
    private readonly eventListeners = new Set<(event: Record<string, unknown>) => void>();

    constructor(storageDir: string) {
        this.storageDir = storageDir;
        this.bleHub = new WsBleBridgeHub();
    }

    get isReady(): boolean {
        return this.ready;
    }

    onEvent(listener: (event: Record<string, unknown>) => void): () => void {
        this.eventListeners.add(listener);
        return () => {
            this.eventListeners.delete(listener);
        };
    }

    private emitEvent(event: Record<string, unknown>): void {
        for (const listener of this.eventListeners) {
            try {
                listener(event);
            } catch {
                // ignore listener errors
            }
        }
    }

    async start(): Promise<void> {
        const environment = Environment.default;
        environment.vars.set("path.root", this.storageDir);
        environment.vars.set("storage.path", this.storageDir);
        environment.set(Ble, this.bleHub);

        environment.get(StorageService);

        const ctrl = new CommissioningController({
            environment: {
                environment,
                id: "sentinel-matter-controller",
            },
            autoConnect: true,
            adminFabricLabel: "Sentinel Home",
            adminVendorId: VendorId(0xfff1),
        });

        await ctrl.start();
        this.controller = ctrl;
        this.ready = true;

        // Wire live state change notifications for already-commissioned nodes
        for (const nodeId of ctrl.getCommissionedNodes()) {
            void this.attachNodeWatcher(nodeId);
        }
    }

    async stop(): Promise<void> {
        this.ready = false;
        await this.bleHub.closeAllChannels();
        if (this.controller) {
            await this.controller.close();
            this.controller = null;
        }
    }

    private async attachNodeWatcher(nodeId: NodeId): Promise<void> {
        if (!this.controller) return;
        try {
            const node = await this.controller.getNode(nodeId);
            node.events.attributeChanged.on(() => {
                void this.summarizeNode(nodeId, node)
                    .then((summary) => {
                        this.emitEvent({
                            type: "node.updated",
                            node: summary,
                        });
                    })
                    .catch(() => {});
            });
            node.events.stateChanged.on(() => {
                void this.summarizeNode(nodeId, node)
                    .then((summary) => {
                        this.emitEvent({
                            type: "node.updated",
                            node: summary,
                        });
                    })
                    .catch(() => {});
            });
        } catch {
            // Node may still be initializing
        }
    }

    getJob(jobId: string): CommissionProgressEvent | null {
        return this.jobs.get(jobId) ?? null;
    }

    startCommissionJob(req: CommissionRequest): CommissionProgressEvent {
        const jobId = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const initial: CommissionProgressEvent = {
            job_id: jobId,
            step: "decoding",
            progress_pct: 10,
            message: "Decoding Matter setup code…",
            done: false,
            error: null,
            node_id: null,
            node: null,
            updated_at: new Date().toISOString(),
        };
        this.jobs.set(jobId, initial);
        this.emitEvent({ type: "commission.progress", job: initial });

        void this.runCommissionJob(jobId, req);
        return initial;
    }

    private updateJob(
        jobId: string,
        patch: Partial<CommissionProgressEvent>,
    ): CommissionProgressEvent {
        const prev = this.jobs.get(jobId) ?? {
            job_id: jobId,
            step: "decoding" as const,
            progress_pct: 0,
            message: "",
            done: false,
            updated_at: new Date().toISOString(),
        };
        const next: CommissionProgressEvent = {
            ...prev,
            ...patch,
            updated_at: new Date().toISOString(),
        };
        this.jobs.set(jobId, next);
        this.emitEvent({ type: "commission.progress", job: next });
        return next;
    }

    private async runCommissionJob(jobId: string, req: CommissionRequest): Promise<void> {
        if (!this.controller || !this.ready) {
            this.updateJob(jobId, {
                step: "failed",
                progress_pct: 100,
                message: "Matter controller is not running yet",
                done: true,
                error: "Matter controller is not ready",
            });
            return;
        }

        let decoded: DecodedMatterCode;
        try {
            decoded = decodeMatterPairingCode(req.pairing_code);
        } catch (err) {
            this.updateJob(jobId, {
                step: "failed",
                progress_pct: 100,
                message: "Invalid Matter setup code",
                done: true,
                error: err instanceof Error ? err.message : "Invalid Matter setup code",
            });
            return;
        }

        const hasBleBridge = this.bleHub.listBridges().length > 0;
        const useBle = Boolean(req.prefer_ble ?? hasBleBridge);

        this.updateJob(jobId, {
            step: useBle ? "waiting_ble" : "commissioning",
            progress_pct: 25,
            message: useBle
                ? "Connecting over Bluetooth & authenticating Matter QR…"
                : "Searching local network for Matter device…",
        });

        try {
            const identifierData: CommissionableDeviceIdentifiers =
                decoded.longDiscriminator !== undefined
                    ? { longDiscriminator: decoded.longDiscriminator }
                    : decoded.shortDiscriminator !== undefined
                      ? { shortDiscriminator: decoded.shortDiscriminator }
                      : {};

            const wifiNetwork =
                req.wifi_ssid && req.wifi_ssid.trim().length > 0
                    ? {
                          wifiSsid: req.wifi_ssid.trim(),
                          wifiCredentials: req.wifi_password ?? "",
                      }
                    : undefined;

            this.updateJob(jobId, {
                step: "commissioning",
                progress_pct: 52,
                message: wifiNetwork
                    ? `Authenticating & sending "${wifiNetwork.wifiSsid}" Wi-Fi credentials…`
                    : "Authenticating Matter session & joining Sentinel fabric…",
            });

            const nodeId = await this.controller.commissionNode({
                passcode: decoded.passcode,
                discovery: {
                    identifierData,
                    discoveryCapabilities: {
                        ble: useBle,
                        onIpNetwork: true,
                    },
                    timeout: Millis(60_000),
                },
                commissioning: {
                    regulatoryLocation: GeneralCommissioning.RegulatoryLocationType.IndoorOutdoor,
                    regulatoryCountryCode: "US",
                    wifiNetwork,
                },
            });

            this.updateJob(jobId, {
                step: "syncing",
                progress_pct: 85,
                message: "Device joined Sentinel fabric — reading capabilities & light controls…",
                node_id: nodeId.toString(),
            });

            const node = await this.controller.getNode(nodeId);
            if (req.name && req.name.trim()) {
                try {
                    const basic = node.getRootClusterClient(BasicInformation.Cluster);
                    if (basic && typeof basic.setNodeLabelAttribute === "function") {
                        await basic.setNodeLabelAttribute(req.name.trim().slice(0, 32));
                    }
                } catch {
                    // Some devices keep NodeLabel read-only; Sentinel still stores custom names
                }
            }

            await this.attachNodeWatcher(nodeId);
            const summary = await this.summarizeNode(nodeId, node);
            this.emitEvent({ type: "node.updated", node: summary });

            this.updateJob(jobId, {
                step: "completed",
                progress_pct: 100,
                message: `Commissioned "${req.name?.trim() || summary.name}" onto Sentinel Matter Fabric`,
                done: true,
                node_id: nodeId.toString(),
                node: summary,
            });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.updateJob(jobId, {
                step: "failed",
                progress_pct: 100,
                message: "Matter commissioning failed",
                done: true,
                error: msg,
            });
        }
    }

    async listNodes(): Promise<MatterNodeSummary[]> {
        if (!this.controller) return [];
        const ids = this.controller.getCommissionedNodes();
        const out: MatterNodeSummary[] = [];
        for (const id of ids) {
            try {
                const node = await this.controller.getNode(id);
                out.push(await this.summarizeNode(id, node));
            } catch {
                out.push({
                    node_id: id.toString(),
                    name: `Matter Node ${id.toString()}`,
                    vendor_name: null,
                    vendor_id: null,
                    product_name: null,
                    product_id: null,
                    serial_number: null,
                    firmware_version: null,
                    kind: "light",
                    reachable: false,
                    on: false,
                    brightness: null,
                    color_temp_k: null,
                    hue: null,
                    saturation: null,
                    supports_dimming: false,
                    supports_color_temp: false,
                    supports_color: false,
                    endpoint_id: 1,
                });
            }
        }
        return out;
    }

    private findPrimaryControlEndpoint(node: PairedNode) {
        const devices = node.getDevices();
        for (const ep of devices) {
            if (
                ep.getClusterClient(ColorControl.Complete) ||
                ep.getClusterClient(LevelControl.Complete) ||
                ep.getClusterClient(OnOff.Complete)
            ) {
                return ep;
            }
        }
        return devices[0] ?? null;
    }

    private async summarizeNode(nodeId: NodeId, node: PairedNode): Promise<MatterNodeSummary> {
        const basic = node.getRootClusterClient(BasicInformation.Cluster);
        let vendorName: string | null = null;
        let vendorId: number | null = null;
        let productName: string | null = null;
        let productId: number | null = null;
        let nodeLabel: string | null = null;
        let serialNumber: string | null = null;
        let firmwareVersion: string | null = null;

        try {
            vendorName = basic?.getVendorNameAttributeFromCache() ?? null;
            const vid = basic?.getVendorIdAttributeFromCache();
            vendorId = vid !== undefined ? Number(vid) : null;
            productName = basic?.getProductNameAttributeFromCache() ?? null;
            const pid = basic?.getProductIdAttributeFromCache();
            productId = pid !== undefined ? Number(pid) : null;
            nodeLabel = basic?.getNodeLabelAttributeFromCache() ?? null;
            serialNumber = basic?.getSerialNumberAttributeFromCache() ?? null;
            firmwareVersion = basic?.getSoftwareVersionStringAttributeFromCache() ?? null;
        } catch {
            // ignore missing optional basic attributes
        }

        const ep = this.findPrimaryControlEndpoint(node);
        const onOff = ep?.getClusterClient(OnOff.Complete);
        const level = ep?.getClusterClient(LevelControl.Complete);
        const color = ep?.getClusterClient(ColorControl.Complete);

        const isOn = Boolean(onOff?.getOnOffAttributeFromCache() ?? false);
        const rawLevel = level?.getCurrentLevelAttributeFromCache();
        const brightness =
            typeof rawLevel === "number" ? Math.round((rawLevel / 254) * 100) : null;

        let colorTempK: number | null = null;
        let hue: number | null = null;
        let saturation: number | null = null;
        const supportsColorTemp = Boolean(color);
        const supportsColor = Boolean(color);

        if (color) {
            const rawMireds = color.getColorTemperatureMiredsAttributeFromCache();
            if (typeof rawMireds === "number" && rawMireds > 0) {
                colorTempK = miredsToKelvin(rawMireds);
            }
            const rawHue = color.getCurrentHueAttributeFromCache();
            const rawSat = color.getCurrentSaturationAttributeFromCache();
            if (typeof rawHue === "number") {
                hue = Math.round((rawHue / 254) * 360);
            }
            if (typeof rawSat === "number") {
                saturation = Math.round((rawSat / 254) * 100);
            }
        }

        const kind: "light" | "outlet" | "switch" =
            level || color ? "light" : "outlet";

        const name =
            (nodeLabel && nodeLabel.trim()) ||
            (productName && productName.trim()) ||
            `Matter Light ${nodeId.toString()}`;

        return {
            node_id: nodeId.toString(),
            name,
            vendor_name: vendorName,
            vendor_id: vendorId,
            product_name: productName,
            product_id: productId,
            serial_number: serialNumber,
            firmware_version: firmwareVersion,
            kind,
            reachable: node.isConnected,
            on: isOn,
            brightness,
            color_temp_k: colorTempK,
            hue,
            saturation,
            supports_dimming: Boolean(level),
            supports_color_temp: supportsColorTemp,
            supports_color: supportsColor,
            endpoint_id: ep?.number ?? 1,
        };
    }

    async executeNodeCommand(
        nodeIdStr: string,
        command: string,
        input: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        if (!this.controller) {
            throw new Error("Matter controller is not started");
        }
        const nodeId = NodeId(BigInt(nodeIdStr));
        const node = await this.controller.getNode(nodeId);
        const ep = this.findPrimaryControlEndpoint(node);
        if (!ep) {
            throw new Error(`No controllable endpoint found on Matter node ${nodeIdStr}`);
        }

        switch (command) {
            case "switch.set_state": {
                const on = Boolean(input.on);
                const onOff = ep.getClusterClient(OnOff.Complete);
                if (!onOff) throw new Error("Node does not expose OnOff cluster");
                if (on) {
                    await onOff.on();
                } else {
                    await onOff.off();
                }
                return { on, reachable: true };
            }
            case "light.set_brightness": {
                const pct = Math.max(0, Math.min(100, Number(input.brightness ?? 100)));
                const level = ep.getClusterClient(LevelControl.Complete);
                if (!level) throw new Error("Node does not expose LevelControl cluster");
                const target = Math.max(1, Math.min(254, Math.round((pct / 100) * 254)));
                if (pct === 0) {
                    const onOff = ep.getClusterClient(OnOff.Complete);
                    if (onOff) await onOff.off();
                    return { on: false, brightness: 0, reachable: true };
                }
                await level.moveToLevelWithOnOff({
                    level: target,
                    transitionTime: 2,
                    optionsMask: {},
                    optionsOverride: {},
                });
                return { on: true, brightness: pct, reachable: true };
            }
            case "light.set_color_temp": {
                const kelvin = Number(input.color_temp_k ?? input.kelvin ?? 3000);
                const color = ep.getClusterClient(ColorControl.Complete);
                if (!color) throw new Error("Node does not expose ColorControl cluster");
                const mireds = kelvinToMireds(kelvin);
                await color.moveToColorTemperature({
                    colorTemperatureMireds: mireds,
                    transitionTime: 2,
                    optionsMask: {},
                    optionsOverride: {},
                });
                const onOff = ep.getClusterClient(OnOff.Complete);
                if (onOff) await onOff.on();
                return { on: true, color_temp_k: kelvin, color_mode: "ct", reachable: true };
            }
            case "light.set_color": {
                const hueDeg = Math.max(0, Math.min(360, Number(input.hue ?? 0)));
                const satPct = Math.max(0, Math.min(100, Number(input.saturation ?? 100)));
                const color = ep.getClusterClient(ColorControl.Complete);
                if (!color) throw new Error("Node does not expose ColorControl cluster");
                const hueByte = Math.round((hueDeg / 360) * 254);
                const satByte = Math.round((satPct / 100) * 254);
                await color.moveToHueAndSaturation({
                    hue: hueByte,
                    saturation: satByte,
                    transitionTime: 2,
                    optionsMask: {},
                    optionsOverride: {},
                });
                const onOff = ep.getClusterClient(OnOff.Complete);
                if (onOff) await onOff.on();
                return {
                    on: true,
                    hue: hueDeg,
                    saturation: satPct,
                    color_mode: "hs",
                    reachable: true,
                };
            }
            case "light.identify": {
                const identify = ep.getClusterClient(Identify.Complete);
                if (identify) {
                    await identify.identify({ identifyTime: 4 });
                } else {
                    const onOff = ep.getClusterClient(OnOff.Complete);
                    if (onOff) {
                        await onOff.toggle();
                        await new Promise((r) => setTimeout(r, 450));
                        await onOff.toggle();
                    }
                }
                return { identified: true, reachable: true };
            }
            case "light.set_label": {
                const label = String(input.name ?? input.label ?? "").trim();
                const basic = node.getRootClusterClient(BasicInformation.Cluster);
                if (basic && label && typeof basic.setNodeLabelAttribute === "function") {
                    try {
                        await basic.setNodeLabelAttribute(label.slice(0, 32));
                    } catch {
                        // Read-only on some Matter firmware; Sentinel persists label in SQLite
                    }
                }
                return { name: label, reachable: true };
            }
            case "matter.open_commissioning_window": {
                const codes = await node.openEnhancedCommissioningWindow(180);
                return {
                    manual_pairing_code: codes.manualPairingCode,
                    qr_pairing_code: codes.qrPairingCode,
                    timeout_seconds: 180,
                };
            }
            default:
                throw new Error(`Unsupported Matter command '${command}'`);
        }
    }

    async removeNode(nodeIdStr: string): Promise<void> {
        if (!this.controller) return;
        const nodeId = NodeId(BigInt(nodeIdStr));
        await this.controller.removeNode(nodeId, true);
    }
}
