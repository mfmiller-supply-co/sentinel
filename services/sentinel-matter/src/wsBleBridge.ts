import {
    Bytes,
    ChannelType,
    Duration,
    Millis,
    Observable,
    ServerAddress,
    ServerAddressBle,
    Timestamp,
    Transport,
} from "@matter/main";
import {
    Ble,
    BleChannel,
    BleChannelClosedError,
    BleError,
    BlePeripheralInterface,
    BtpCodec,
    BtpSessionHandler,
    CommissionableDevice,
    CommissionableDeviceIdentifiers,
    CommissionableDeviceIdentity,
    MatterBle,
    Scanner,
} from "@matter/main/protocol";
import { WebSocket } from "ws";

export interface BleBridgeInfo {
    bridgeId: string;
    label: string;
    kind: "web_bluetooth" | "esp32" | "local" | "unknown";
    connectedAt: string;
    deviceCount: number;
}

export interface BridgeDiscoveredDevice {
    bridgeId: string;
    deviceId: string;
    name?: string;
    discriminator?: number | null;
    vendorId?: number | null;
    productId?: number | null;
    rssi?: number | null;
    /** True when the user explicitly picked this peripheral in Browser Web Bluetooth for the active job. */
    selectedForSession?: boolean;
    discoveredAt: number;
}

type BridgeInboundMsg =
    | {
          type: "hello";
          bridgeId?: string;
          label?: string;
          kind?: "web_bluetooth" | "esp32" | "local";
      }
    | {
          type: "device";
          deviceId: string;
          name?: string;
          discriminator?: number | null;
          vendorId?: number | null;
          productId?: number | null;
          rssi?: number | null;
          serviceDataHex?: string;
          selectedForSession?: boolean;
      }
    | {
          type: "connected";
          deviceId: string;
          attMtu?: number;
      }
    | {
          type: "connect_error";
          deviceId: string;
          error: string;
      }
    | {
          type: "indication";
          deviceId: string;
          dataHex: string;
      }
    | {
          type: "write_ack";
          requestId: string;
          ok: boolean;
          error?: string;
      }
    | {
          type: "disconnected";
          deviceId: string;
          reason?: string;
      }
    | {
          type: "ping";
      };

interface BridgeConnection {
    id: string;
    label: string;
    kind: "web_bluetooth" | "esp32" | "local" | "unknown";
    connectedAt: string;
    ws: WebSocket;
    devices: Map<string, BridgeDiscoveredDevice>;
}

interface PendingConnect {
    resolve: (attMtu: number) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
}

interface PendingWrite {
    resolve: () => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
}

interface ActiveDiscoveryWaiter {
    identifier: CommissionableDeviceIdentifiers;
    callback: (device: CommissionableDevice) => void;
    matchedIds: Set<string>;
    finish: () => void;
}

function bytesToHex(data: Bytes): string {
    return Buffer.from(Bytes.of(data)).toString("hex");
}

function hexToBytes(hex: string): Uint8Array {
    return new Uint8Array(Buffer.from(hex.replace(/[^0-9a-fA-F]/g, ""), "hex"));
}

function toCommissionableDevice(
    dev: BridgeDiscoveredDevice,
    fallbackDiscriminator = 0,
): CommissionableDevice {
    const disc = typeof dev.discriminator === "number" ? dev.discriminator : fallbackDiscriminator;
    const addr: ServerAddressBle = {
        type: "ble",
        peripheralAddress: `${dev.bridgeId}::${dev.deviceId}`,
        discoveredAt: Timestamp(dev.discoveredAt),
        ttl: Millis(120_000),
    };
    const vp =
        typeof dev.vendorId === "number"
            ? typeof dev.productId === "number"
                ? `${dev.vendorId}+${dev.productId}`
                : `${dev.vendorId}`
            : undefined;
    return {
        deviceIdentifier: addr.peripheralAddress,
        D: disc,
        CM: 1,
        VP: vp,
        DN: dev.name,
        addresses: [addr],
        discoveredAt: Timestamp(dev.discoveredAt),
        ttl: Millis(120_000),
    };
}

function matchesIdentifier(
    dev: BridgeDiscoveredDevice,
    identifier: CommissionableDeviceIdentifiers,
): { matched: boolean; fallbackDiscriminator: number } {
    if ("longDiscriminator" in identifier) {
        if (typeof dev.discriminator === "number") {
            return {
                matched: dev.discriminator === identifier.longDiscriminator,
                fallbackDiscriminator: identifier.longDiscriminator,
            };
        }
        // Browser Web Bluetooth cannot read raw 0xFFF6 serviceData bytes without experimental flags,
        // so an explicitly user-selected peripheral is matched to the active commissioning discriminator.
        return {
            matched: Boolean(dev.selectedForSession),
            fallbackDiscriminator: identifier.longDiscriminator,
        };
    }
    if ("shortDiscriminator" in identifier) {
        if (typeof dev.discriminator === "number") {
            return {
                matched: ((dev.discriminator >> 8) & 0x0f) === identifier.shortDiscriminator,
                fallbackDiscriminator: dev.discriminator,
            };
        }
        return {
            matched: Boolean(dev.selectedForSession),
            fallbackDiscriminator: identifier.shortDiscriminator << 8,
        };
    }
    if ("vendorId" in identifier) {
        const vMatch = dev.vendorId === Number(identifier.vendorId);
        const pMatch =
            identifier.productId === undefined || dev.productId === identifier.productId;
        return {
            matched: (vMatch && pMatch) || Boolean(dev.selectedForSession),
            fallbackDiscriminator: dev.discriminator ?? 0,
        };
    }
    if ("productId" in identifier) {
        return {
            matched: dev.productId === identifier.productId || Boolean(dev.selectedForSession),
            fallbackDiscriminator: dev.discriminator ?? 0,
        };
    }
    if ("instanceId" in identifier) {
        return {
            matched: dev.deviceId === identifier.instanceId || Boolean(dev.selectedForSession),
            fallbackDiscriminator: dev.discriminator ?? 0,
        };
    }
    return { matched: true, fallbackDiscriminator: dev.discriminator ?? 0 };
}

class WsBleChannel extends BleChannel<Bytes> {
    readonly name: string;
    private readonly btpSession: BtpSessionHandler;
    private readonly incomingQueue: Bytes[] = [];
    private readonly incomingResolvers: Array<(result: IteratorResult<Bytes>) => void> = [];
    private readonly closeListeners = new Set<() => void>();
    private readonly onMessageDispatch: (data: Bytes) => void;

    constructor(
        name: string,
        btpSession: BtpSessionHandler,
        onMessageDispatch: (data: Bytes) => void,
    ) {
        super();
        this.name = name;
        this.btpSession = btpSession;
        this.onMessageDispatch = onMessageDispatch;
        this.btpSession.closed.on(() => {
            this.handleClosed();
        });
    }

    pushMatterMessage(data: Bytes): void {
        if (this.isClosed) return;
        this.onMessageDispatch(data);
        const waiter = this.incomingResolvers.shift();
        if (waiter) {
            waiter({ value: data, done: false });
        } else {
            this.incomingQueue.push(data);
        }
    }

    handleClosed(): void {
        if (this.isClosed) return;
        this.emitClosed();
        for (const listener of this.closeListeners) {
            try {
                listener();
            } catch {
                // ignore listener errors
            }
        }
        this.closeListeners.clear();
        while (this.incomingResolvers.length > 0) {
            const waiter = this.incomingResolvers.shift();
            waiter?.({ value: undefined, done: true });
        }
    }

    async send(data: Bytes): Promise<void> {
        if (this.isClosed) {
            throw new BleChannelClosedError("BLE channel is closed");
        }
        await this.btpSession.sendMatterMessage(data);
    }

    async close(): Promise<void> {
        if (!this.isClosed) {
            await this.btpSession.close();
            this.handleClosed();
        }
    }

    onClose(listener: () => void): Transport.Listener {
        if (this.isClosed) {
            listener();
            return { close: async () => {} };
        }
        this.closeListeners.add(listener);
        return {
            close: async () => {
                this.closeListeners.delete(listener);
            },
        };
    }

    [Symbol.asyncIterator](): AsyncIterator<Bytes> {
        return {
            next: async (): Promise<IteratorResult<Bytes>> => {
                const queued = this.incomingQueue.shift();
                if (queued !== undefined) {
                    return { value: queued, done: false };
                }
                if (this.isClosed) {
                    return { value: undefined, done: true };
                }
                return await new Promise<IteratorResult<Bytes>>((resolve) => {
                    this.incomingResolvers.push(resolve);
                });
            },
        };
    }
}

class WsBleScanner implements Scanner {
    readonly type = ChannelType.BLE;
    private readonly hub: WsBleBridgeHub;
    private readonly waiters = new Set<ActiveDiscoveryWaiter>();

    constructor(hub: WsBleBridgeHub) {
        this.hub = hub;
    }

    notifyDevice(dev: BridgeDiscoveredDevice): void {
        for (const waiter of this.waiters) {
            const { matched, fallbackDiscriminator } = matchesIdentifier(dev, waiter.identifier);
            if (!matched) continue;
            const key = `${dev.bridgeId}::${dev.deviceId}`;
            if (waiter.matchedIds.has(key)) continue;
            waiter.matchedIds.add(key);
            waiter.callback(toCommissionableDevice(dev, fallbackDiscriminator));
        }
    }

    async findCommissionableDevicesContinuously(
        identifier: CommissionableDeviceIdentifiers,
        callback: (device: CommissionableDevice) => void,
        timeout: Duration = Millis(30_000),
        cancelSignal?: Promise<void>,
    ): Promise<CommissionableDevice[]> {
        const discovered: CommissionableDevice[] = [];
        const matchedIds = new Set<string>();

        const emit = (device: CommissionableDevice) => {
            if (matchedIds.has(device.deviceIdentifier)) return;
            matchedIds.add(device.deviceIdentifier);
            discovered.push(device);
            callback(device);
        };

        // Immediately emit any already-known matching BLE peripherals (e.g. picked in Web Bluetooth)
        for (const dev of this.hub.listDiscoveredDevices()) {
            const { matched, fallbackDiscriminator } = matchesIdentifier(dev, identifier);
            if (matched) {
                emit(toCommissionableDevice(dev, fallbackDiscriminator));
            }
        }

        const discriminator =
            "longDiscriminator" in identifier ? identifier.longDiscriminator : undefined;
        this.hub.broadcastToBridges({ type: "scan_start", discriminator });

        await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                this.waiters.delete(waiter);
                this.hub.broadcastToBridges({ type: "scan_stop" });
                resolve();
            };

            const waiter: ActiveDiscoveryWaiter = {
                identifier,
                callback: emit,
                matchedIds: new Set(matchedIds),
                finish,
            };
            this.waiters.add(waiter);

            const timer = setTimeout(finish, Number(timeout));
            cancelSignal?.then(finish, finish);
        });

        return discovered;
    }

    getDiscoveredCommissionableDevices(
        identifier: CommissionableDeviceIdentifiers,
    ): CommissionableDevice[] {
        const out: CommissionableDevice[] = [];
        for (const dev of this.hub.listDiscoveredDevices()) {
            const { matched, fallbackDiscriminator } = matchesIdentifier(dev, identifier);
            if (matched) {
                out.push(toCommissionableDevice(dev, fallbackDiscriminator));
            }
        }
        return out;
    }

    cancelCommissionableDeviceDiscovery(
        identifier: CommissionableDeviceIdentifiers,
        _resolvePromise = true,
    ): void {
        for (const waiter of this.waiters) {
            if (JSON.stringify(waiter.identifier) === JSON.stringify(identifier)) {
                waiter.finish();
            }
        }
    }

    forgetCommissionedDevice(
        addresses: readonly ServerAddress[],
        _identity?: CommissionableDeviceIdentity,
    ): void {
        for (const addr of addresses) {
            if (ServerAddress.isBle(addr)) {
                this.hub.forgetDevice(addr.peripheralAddress);
            }
        }
    }

    async close(): Promise<void> {
        for (const waiter of Array.from(this.waiters)) {
            waiter.finish();
        }
    }
}

class WsBleCentralTransport implements Transport {
    private readonly hub: WsBleBridgeHub;
    private readonly dataListeners = new Set<(socket: WsBleChannel, data: Bytes) => void>();

    constructor(hub: WsBleBridgeHub) {
        this.hub = hub;
    }

    onData(listener: (socket: WsBleChannel, data: Bytes) => void): Transport.Listener {
        this.dataListeners.add(listener);
        return {
            close: async () => {
                this.dataListeners.delete(listener);
            },
        };
    }

    supports(type: ChannelType, _address?: string): boolean {
        return type === ChannelType.BLE;
    }

    async openChannel(
        address: ServerAddress,
        options?: Transport.OpenChannelOptions,
    ): Promise<WsBleChannel> {
        if (!ServerAddress.isBle(address)) {
            throw new BleError(`Expected BLE address, got ${ServerAddress.urlFor(address)}`);
        }
        return await this.hub.openBtpChannel(
            address.peripheralAddress,
            (channel, data) => {
                for (const listener of this.dataListeners) {
                    listener(channel, data);
                }
            },
            options?.abort,
        );
    }

    async close(): Promise<void> {
        this.dataListeners.clear();
        await this.hub.closeAllChannels();
    }
}

/**
 * Matter.js `Ble` implementation backed by remote WebSocket BLE bridges
 * (Chrome Web Bluetooth in the Sentinel UI, ESP32 Wi-Fi BLE Proxies, or local BLE helpers).
 */
export class WsBleBridgeHub extends Ble {
    private readonly bridges = new Map<string, BridgeConnection>();
    private readonly pendingConnects = new Map<string, PendingConnect>();
    private readonly pendingWrites = new Map<string, PendingWrite>();
    private readonly indicationHandlers = new Map<string, (data: Uint8Array) => void>();
    private readonly activeChannels = new Map<string, WsBleChannel>();
    private readonly bleScanner: WsBleScanner;
    private readonly bleTransport: WsBleCentralTransport;
    private writeSeq = 0;

    readonly bridgesChanged = Observable<[]>();

    constructor() {
        super();
        this.bleScanner = new WsBleScanner(this);
        this.bleTransport = new WsBleCentralTransport(this);
    }

    get peripheralInterface(): BlePeripheralInterface {
        throw new BleError("Sentinel Matter controller does not act as a BLE peripheral");
    }

    get centralInterface(): Transport {
        return this.bleTransport;
    }

    get scanner(): Scanner {
        return this.bleScanner;
    }

    listBridges(): BleBridgeInfo[] {
        return Array.from(this.bridges.values()).map((b) => ({
            bridgeId: b.id,
            label: b.label,
            kind: b.kind,
            connectedAt: b.connectedAt,
            deviceCount: b.devices.size,
        }));
    }

    listDiscoveredDevices(): BridgeDiscoveredDevice[] {
        const out: BridgeDiscoveredDevice[] = [];
        for (const bridge of this.bridges.values()) {
            for (const dev of bridge.devices.values()) {
                out.push(dev);
            }
        }
        return out;
    }

    forgetDevice(peripheralAddress: string): void {
        const [bridgeId, deviceId] = this.splitAddress(peripheralAddress);
        const bridge = this.bridges.get(bridgeId);
        bridge?.devices.delete(deviceId);
    }

    broadcastToBridges(payload: Record<string, unknown>): void {
        const text = JSON.stringify(payload);
        for (const bridge of this.bridges.values()) {
            if (bridge.ws.readyState === WebSocket.OPEN) {
                bridge.ws.send(text);
            }
        }
    }

    attachBridgeSocket(ws: WebSocket): void {
        const defaultId = `ble-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        let conn: BridgeConnection = {
            id: defaultId,
            label: "BLE Proxy",
            kind: "unknown",
            connectedAt: new Date().toISOString(),
            ws,
            devices: new Map(),
        };
        this.bridges.set(conn.id, conn);
        this.bridgesChanged.emit();

        ws.on("message", (raw) => {
            let msg: BridgeInboundMsg;
            try {
                msg = JSON.parse(raw.toString()) as BridgeInboundMsg;
            } catch {
                return;
            }
            if (!msg || typeof msg.type !== "string") return;

            switch (msg.type) {
                case "hello": {
                    const nextId = msg.bridgeId?.trim() || conn.id;
                    if (nextId !== conn.id) {
                        this.bridges.delete(conn.id);
                        conn = { ...conn, id: nextId };
                        this.bridges.set(conn.id, conn);
                    }
                    conn.label = msg.label?.trim() || conn.label;
                    conn.kind = msg.kind ?? conn.kind;
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: "hello_ack", bridgeId: conn.id }));
                    }
                    this.bridgesChanged.emit();
                    break;
                }
                case "device": {
                    let discriminator = msg.discriminator ?? null;
                    let vendorId = msg.vendorId ?? null;
                    let productId = msg.productId ?? null;
                    if (msg.serviceDataHex) {
                        try {
                            const decoded = BtpCodec.decodeBleAdvertisementServiceData(
                                hexToBytes(msg.serviceDataHex),
                            );
                            discriminator = decoded.discriminator;
                            vendorId = decoded.vendorId;
                            productId = decoded.productId;
                        } catch {
                            // Keep explicit metadata if serviceData wasn't standard Matter format
                        }
                    }
                    const dev: BridgeDiscoveredDevice = {
                        bridgeId: conn.id,
                        deviceId: msg.deviceId,
                        name: msg.name,
                        discriminator,
                        vendorId,
                        productId,
                        rssi: msg.rssi ?? null,
                        selectedForSession: Boolean(msg.selectedForSession),
                        discoveredAt: Date.now(),
                    };
                    conn.devices.set(dev.deviceId, dev);
                    this.bleScanner.notifyDevice(dev);
                    this.bridgesChanged.emit();
                    break;
                }
                case "connected": {
                    const key = `${conn.id}::${msg.deviceId}`;
                    const pending = this.pendingConnects.get(key);
                    if (pending) {
                        clearTimeout(pending.timer);
                        this.pendingConnects.delete(key);
                        pending.resolve(msg.attMtu ?? 247);
                    }
                    break;
                }
                case "connect_error": {
                    const key = `${conn.id}::${msg.deviceId}`;
                    const pending = this.pendingConnects.get(key);
                    if (pending) {
                        clearTimeout(pending.timer);
                        this.pendingConnects.delete(key);
                        pending.reject(new BleError(msg.error || "BLE connect failed"));
                    }
                    break;
                }
                case "indication": {
                    const key = `${conn.id}::${msg.deviceId}`;
                    const handler = this.indicationHandlers.get(key);
                    if (handler) {
                        handler(hexToBytes(msg.dataHex));
                    }
                    break;
                }
                case "write_ack": {
                    const pending = this.pendingWrites.get(msg.requestId);
                    if (pending) {
                        clearTimeout(pending.timer);
                        this.pendingWrites.delete(msg.requestId);
                        if (msg.ok) {
                            pending.resolve();
                        } else {
                            pending.reject(new BleError(msg.error || "BLE GATT write failed"));
                        }
                    }
                    break;
                }
                case "disconnected": {
                    const key = `${conn.id}::${msg.deviceId}`;
                    this.handlePeripheralDisconnected(key);
                    break;
                }
                case "ping": {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: "pong" }));
                    }
                    break;
                }
            }
        });

        ws.on("close", () => {
            this.bridges.delete(conn.id);
            for (const key of Array.from(this.pendingConnects.keys())) {
                if (key.startsWith(`${conn.id}::`)) {
                    const p = this.pendingConnects.get(key);
                    if (p) {
                        clearTimeout(p.timer);
                        p.reject(new BleChannelClosedError("BLE bridge disconnected"));
                    }
                    this.pendingConnects.delete(key);
                }
            }
            for (const key of Array.from(this.activeChannels.keys())) {
                if (key.startsWith(`${conn.id}::`)) {
                    this.handlePeripheralDisconnected(key);
                }
            }
            this.bridgesChanged.emit();
        });
    }

    private splitAddress(peripheralAddress: string): [string, string] {
        const sep = peripheralAddress.indexOf("::");
        if (sep === -1) {
            return ["", peripheralAddress];
        }
        return [peripheralAddress.slice(0, sep), peripheralAddress.slice(sep + 2)];
    }

    private handlePeripheralDisconnected(key: string): void {
        this.indicationHandlers.delete(key);
        const ch = this.activeChannels.get(key);
        if (ch) {
            this.activeChannels.delete(key);
            ch.handleClosed();
        }
    }

    private async writeC1(
        bridge: BridgeConnection,
        deviceId: string,
        data: Bytes,
    ): Promise<void> {
        if (bridge.ws.readyState !== WebSocket.OPEN) {
            throw new BleChannelClosedError("BLE bridge socket closed");
        }
        const requestId = `w-${++this.writeSeq}`;
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingWrites.delete(requestId);
                reject(new BleError("BLE GATT write timed out"));
            }, 12_000);
            this.pendingWrites.set(requestId, { resolve, reject, timer });
            bridge.ws.send(
                JSON.stringify({
                    type: "write_c1",
                    requestId,
                    deviceId,
                    dataHex: bytesToHex(data),
                }),
            );
        });
    }

    async openBtpChannel(
        peripheralAddress: string,
        onMatterMessage: (channel: WsBleChannel, data: Bytes) => void,
        abort?: AbortSignal,
    ): Promise<WsBleChannel> {
        const [bridgeId, deviceId] = this.splitAddress(peripheralAddress);
        const bridge = this.bridges.get(bridgeId);
        if (!bridge || bridge.ws.readyState !== WebSocket.OPEN) {
            throw new BleError(`BLE bridge '${bridgeId}' is not connected`);
        }

        const key = `${bridgeId}::${deviceId}`;
        // 1. Connect BLE peripheral and subscribe to C2 indications via the bridge
        const attMtu = await new Promise<number>((resolve, reject) => {
            if (abort?.aborted) {
                reject(new BleError("BLE open aborted"));
                return;
            }
            const timer = setTimeout(() => {
                this.pendingConnects.delete(key);
                reject(new BleError("Timed out connecting to BLE device"));
            }, 20_000);
            const onAbort = () => {
                clearTimeout(timer);
                this.pendingConnects.delete(key);
                reject(new BleError("BLE open aborted"));
            };
            abort?.addEventListener("abort", onAbort, { once: true });
            this.pendingConnects.set(key, {
                resolve: (mtu) => {
                    abort?.removeEventListener("abort", onAbort);
                    resolve(mtu);
                },
                reject: (err) => {
                    abort?.removeEventListener("abort", onAbort);
                    reject(err);
                },
                timer,
            });
            bridge.ws.send(JSON.stringify({ type: "connect", deviceId }));
        });

        // 2. Perform Matter BTP Handshake over C1/C2
        const requestedSegmentSize = MatterBle.btpSegmentSizeFromAttMtu(attMtu);
        const handshakeReq = BtpCodec.encodeBtpHandshakeRequest({
            versions: MatterBle.BTP_SUPPORTED_VERSIONS,
            attMtu,
            clientWindowSize: 5,
        });

        const handshakeResp = await new Promise<Uint8Array>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.indicationHandlers.delete(key);
                reject(new BleError("Timed out waiting for Matter BTP handshake response"));
            }, 10_000);
            this.indicationHandlers.set(key, (bytes) => {
                if (BtpCodec.isHandshakeResponse(bytes)) {
                    clearTimeout(timer);
                    this.indicationHandlers.delete(key);
                    resolve(bytes);
                }
            });
            void this.writeC1(bridge, deviceId, handshakeReq).catch((err) => {
                clearTimeout(timer);
                this.indicationHandlers.delete(key);
                reject(err);
            });
        });

        // 3. Create BTP Session Handler + BleChannel
        let channelRef: WsBleChannel | null = null;
        const btpSession = await BtpSessionHandler.createAsCentral(
            handshakeResp,
            async (data) => {
                await this.writeC1(bridge, deviceId, data);
            },
            async () => {
                this.indicationHandlers.delete(key);
                if (bridge.ws.readyState === WebSocket.OPEN) {
                    bridge.ws.send(JSON.stringify({ type: "disconnect", deviceId }));
                }
            },
            async (matterPayload) => {
                channelRef?.pushMatterMessage(matterPayload);
            },
            requestedSegmentSize,
        );

        const channel = new WsBleChannel(`ws-ble://${key}`, btpSession, (data) => {
            if (channelRef) {
                onMatterMessage(channelRef, data);
            }
        });
        channelRef = channel;
        this.activeChannels.set(key, channel);

        this.indicationHandlers.set(key, (bytes) => {
            void btpSession.handleIncomingBleData(bytes).catch(() => {
                channel.handleClosed();
            });
        });

        channel.closed.on(() => {
            this.activeChannels.delete(key);
            this.indicationHandlers.delete(key);
        });

        return channel;
    }

    async closeAllChannels(): Promise<void> {
        for (const ch of Array.from(this.activeChannels.values())) {
            await ch.close();
        }
        this.activeChannels.clear();
    }
}
