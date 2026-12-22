/**
 * Browser Web Bluetooth -> Sentinel Matter BLE Proxy bridge (`0xFFF6`).
 *
 * Allows Chrome/Edge/Arc on macOS, Windows, Linux, or Android to act as the
 * Bluetooth Low Energy radio for Sentinel's local `sentinel-matter` controller
 * over an authenticated WebSocket (`/api/v1/matter/ble-proxy`).
 */

const MATTER_SERVICE_UUID = 0xfff6;
const MATTER_C1_UUID = "18ee2ef5-263d-4559-959f-4f9c429f9d11";
const MATTER_C2_UUID = "18ee2ef5-263d-4559-959f-4f9c429f9d12";

interface WebBluetoothCharacteristic {
    writeValueWithResponse?: (value: BufferSource) => Promise<void>;
    writeValue: (value: BufferSource) => Promise<void>;
    startNotifications: () => Promise<WebBluetoothCharacteristic>;
    stopNotifications: () => Promise<WebBluetoothCharacteristic>;
    addEventListener: (
        type: "characteristicvaluechanged",
        listener: (event: Event & { target: { value?: DataView } }) => void,
    ) => void;
    removeEventListener: (
        type: "characteristicvaluechanged",
        listener: (event: Event & { target: { value?: DataView } }) => void,
    ) => void;
}

interface WebBluetoothService {
    getCharacteristic: (uuid: string) => Promise<WebBluetoothCharacteristic>;
}

interface WebBluetoothGatt {
    connected: boolean;
    connect: () => Promise<WebBluetoothGatt>;
    disconnect: () => void;
    getPrimaryService: (service: number | string) => Promise<WebBluetoothService>;
}

interface WebBluetoothDevice {
    id: string;
    name?: string;
    gatt?: WebBluetoothGatt;
    addEventListener: (type: "gattserverdisconnected", listener: () => void) => void;
    removeEventListener: (type: "gattserverdisconnected", listener: () => void) => void;
}

interface WebBluetoothNavigator extends Navigator {
    bluetooth?: {
        requestDevice: (options: {
            filters: Array<{ services: Array<number | string> }>;
            optionalServices?: Array<number | string>;
        }) => Promise<WebBluetoothDevice>;
    };
}

function bytesToHex(view: DataView): string {
    const out: string[] = [];
    for (let i = 0; i < view.byteLength; i++) {
        out.push(view.getUint8(i).toString(16).padStart(2, "0"));
    }
    return out.join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
    const clean = hex.replace(/[^0-9a-fA-F]/g, "");
    const len = Math.floor(clean.length / 2);
    const out = new Uint8Array(new ArrayBuffer(len));
    for (let i = 0; i < len; i++) {
        out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
}

export function isWebBluetoothSupported(): boolean {
    if (typeof navigator === "undefined") return false;
    return Boolean((navigator as WebBluetoothNavigator).bluetooth?.requestDevice);
}

export interface BrowserBleBridgeSession {
    deviceName: string;
    deviceId: string;
    close: () => void;
}

/**
 * Prompts the user to pick the nearby Matter device (`0xFFF6`) via Browser Web Bluetooth
 * and opens a live authenticated WebSocket bridge to `/api/v1/matter/ble-proxy`.
 */
export async function startBrowserMatterBleBridge(options?: {
    onStatus?: (msg: string) => void;
    onClosed?: (reason?: string) => void;
}): Promise<BrowserBleBridgeSession> {
    const bt = (navigator as WebBluetoothNavigator).bluetooth;
    if (!bt?.requestDevice) {
        throw new Error(
            "This browser does not support Web Bluetooth. Use Chrome on Mac/Android, or connect a $6 ESP32 BLE Proxy.",
        );
    }

    options?.onStatus?.("Pick your new Matter light in the browser Bluetooth picker…");
    const device = await bt.requestDevice({
        filters: [{ services: [MATTER_SERVICE_UUID] }],
        optionalServices: [MATTER_SERVICE_UUID],
    });
    const deviceId = device.id || `wb-${Date.now().toString(36)}`;
    const deviceName = device.name?.trim() || "Matter Device";

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProto}//${window.location.host}/api/v1/matter/ble-proxy`;

    options?.onStatus?.(`Connecting "${deviceName}" to Sentinel Matter Controller…`);
    const ws = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            ws.close();
            reject(new Error("Timed out opening Sentinel BLE proxy WebSocket"));
        }, 10_000);
        ws.onopen = () => {
            window.clearTimeout(timer);
            resolve();
        };
        ws.onerror = () => {
            window.clearTimeout(timer);
            reject(new Error("Could not connect to Sentinel Matter BLE proxy"));
        };
    });

    const bridgeId = `web-bt-${Date.now().toString(36)}`;
    let c1Char: WebBluetoothCharacteristic | null = null;
    let c2Char: WebBluetoothCharacteristic | null = null;
    let closed = false;

    const sendWs = (payload: Record<string, unknown>) => {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(payload));
        }
    };

    const handleIndication = (event: Event & { target: { value?: DataView } }) => {
        const val = event.target?.value;
        if (!val) return;
        sendWs({
            type: "indication",
            deviceId,
            dataHex: bytesToHex(val),
        });
    };

    const handleGattDisconnected = () => {
        c1Char = null;
        c2Char = null;
        sendWs({ type: "disconnected", deviceId });
    };
    device.addEventListener("gattserverdisconnected", handleGattDisconnected);

    const cleanup = (reason?: string) => {
        if (closed) return;
        closed = true;
        device.removeEventListener("gattserverdisconnected", handleGattDisconnected);
        if (c2Char) {
            c2Char.removeEventListener("characteristicvaluechanged", handleIndication);
            void c2Char.stopNotifications().catch(() => {});
        }
        try {
            if (device.gatt?.connected) {
                device.gatt.disconnect();
            }
        } catch {
            // ignore disconnect errors
        }
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
        }
        options?.onClosed?.(reason);
    };

    ws.onmessage = (evt) => {
        let msg: Record<string, unknown>;
        try {
            msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
        } catch {
            return;
        }
        const type = String(msg.type || "");
        if (type === "error") {
            cleanup(String(msg.error || "Matter BLE proxy error"));
            return;
        }
        if (type === "connect") {
            void (async () => {
                try {
                    if (!device.gatt) {
                        throw new Error("Selected Bluetooth device has no GATT server");
                    }
                    const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
                    const svc = await server.getPrimaryService(MATTER_SERVICE_UUID);
                    c1Char = await svc.getCharacteristic(MATTER_C1_UUID);
                    c2Char = await svc.getCharacteristic(MATTER_C2_UUID);
                    c2Char.addEventListener("characteristicvaluechanged", handleIndication);
                    await c2Char.startNotifications();
                    sendWs({
                        type: "connected",
                        deviceId,
                        attMtu: 247,
                    });
                } catch (err) {
                    sendWs({
                        type: "connect_error",
                        deviceId,
                        error: err instanceof Error ? err.message : "BLE GATT connect failed",
                    });
                }
            })();
        } else if (type === "write_c1") {
            const requestId = String(msg.requestId || "");
            const data = hexToBytes(String(msg.dataHex || ""));
            void (async () => {
                try {
                    if (!c1Char) throw new Error("Matter C1 characteristic not connected");
                    if (typeof c1Char.writeValueWithResponse === "function") {
                        await c1Char.writeValueWithResponse(data);
                    } else {
                        await c1Char.writeValue(data);
                    }
                    sendWs({ type: "write_ack", requestId, ok: true });
                } catch (err) {
                    sendWs({
                        type: "write_ack",
                        requestId,
                        ok: false,
                        error: err instanceof Error ? err.message : "BLE write failed",
                    });
                }
            })();
        } else if (type === "disconnect") {
            try {
                if (device.gatt?.connected) {
                    device.gatt.disconnect();
                }
            } catch {
                // ignore
            }
        }
    };

    ws.onclose = () => {
        cleanup("BLE bridge closed");
    };

    sendWs({
        type: "hello",
        bridgeId,
        label: `Browser Bluetooth (${deviceName})`,
        kind: "web_bluetooth",
    });
    sendWs({
        type: "device",
        deviceId,
        name: deviceName,
        selectedForSession: true,
    });

    return {
        deviceName,
        deviceId,
        close: () => cleanup(),
    };
}
