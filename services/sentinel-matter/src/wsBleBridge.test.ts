import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { Bytes } from "@matter/main";
import { BleChannel, BtpCodec } from "@matter/main/protocol";
import { decodeMatterPairingCode } from "./controller.js";
import { WsBleBridgeHub } from "./wsBleBridge.js";

test("decodeMatterPairingCode decodes official Matter QR and 11-digit manual setup codes", () => {
    // Official Matter specification test vector: MT:Y.K9042C00KA0648G00
    const qr = decodeMatterPairingCode("MT:Y.K9042C00KA0648G00");
    assert.equal(qr.kind, "qr");
    assert.equal(qr.passcode, 20202021);
    assert.equal(qr.longDiscriminator, 3840);
    assert.equal(qr.vendorId, 65521);
    assert.equal(qr.productId, 32768);

    const manual = decodeMatterPairingCode("3497-011-2332");
    assert.equal(manual.kind, "manual");
    assert.equal(manual.passcode, 20202021);
    assert.equal(manual.shortDiscriminator, 15);
});

test("WsBleBridgeHub matches Web Bluetooth selected peripherals and completes BTP handshake over WebSocket", async () => {
    const hub = new WsBleBridgeHub();
    const wss = new WebSocketServer({ port: 0 });
    const addr = wss.address();
    assert.ok(addr && typeof addr === "object");

    wss.on("connection", (ws) => {
        hub.attachBridgeSocket(ws);
    });

    const client = new WebSocket(`ws://127.0.0.1:${addr.port}`);
    await new Promise<void>((resolve) => client.once("open", () => resolve()));

    try {
        // Respond to controller connect + BTP handshake request like a real Matter bulb over GATT C1/C2
        client.on("message", (raw) => {
            const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
            if (msg.type === "connect") {
                client.send(
                    JSON.stringify({
                        type: "connected",
                        deviceId: msg.deviceId,
                        attMtu: 247,
                    }),
                );
            } else if (msg.type === "write_c1") {
                const reqId = String(msg.requestId);
                const bytes = new Uint8Array(Buffer.from(String(msg.dataHex), "hex"));
                client.send(JSON.stringify({ type: "write_ack", requestId: reqId, ok: true }));
                // If this is a BTP handshake request, send back a valid BTP handshake response
                if (bytes[0] === 0x65 && bytes[1] === 0x6c) {
                    const resp = BtpCodec.encodeBtpHandshakeResponse({
                        version: 4,
                        attMtu: 247,
                        windowSize: 5,
                    });
                    client.send(
                        JSON.stringify({
                            type: "indication",
                            deviceId: msg.deviceId,
                            dataHex: Buffer.from(Bytes.of(resp)).toString("hex"),
                        }),
                    );
                }
            }
        });

        client.send(
            JSON.stringify({
                type: "hello",
                bridgeId: "chrome-mac",
                label: "MacBook Chrome BLE",
                kind: "web_bluetooth",
            }),
        );
        client.send(
            JSON.stringify({
                type: "device",
                deviceId: "lifx-bulb-1",
                name: "LIFX Matter Bulb",
                selectedForSession: true,
            }),
        );

        await new Promise((r) => setTimeout(r, 80));
        const bridges = hub.listBridges();
        assert.equal(bridges.length, 1);
        assert.equal(bridges[0]?.label, "MacBook Chrome BLE");

        const found = hub.scanner.getDiscoveredCommissionableDevices({ longDiscriminator: 3840 });
        assert.equal(found.length, 1);
        assert.equal(found[0]?.D, 3840);
        const bleAddr = found[0]?.addresses[0];
        assert.ok(bleAddr);

        const channel = (await hub.centralInterface.openChannel(bleAddr)) as BleChannel;
        assert.equal(channel.isClosed, false);
        await channel.close();
        assert.equal(channel.isClosed, true);
    } finally {
        client.close();
        await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
});
