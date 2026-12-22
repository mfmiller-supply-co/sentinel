import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { SentinelMatterController, decodeMatterPairingCode } from "./controller.js";

const HOST = process.env.SENTINEL_MATTER_HOST || "127.0.0.1";
const PORT = Number(process.env.SENTINEL_MATTER_PORT || "5580");
const STORAGE_DIR =
    process.env.SENTINEL_MATTER_STORAGE_DIR ||
    path.join(os.homedir(), ".local", "share", "sentinel", "matter");
const AUTH_TOKEN = (process.env.SENTINEL_MATTER_TOKEN || "").trim();

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
    });
    res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, unknown>;
}

function isAuthorized(req: http.IncomingMessage): boolean {
    if (!AUTH_TOKEN) return true;
    const header = req.headers.authorization || "";
    if (header === `Bearer ${AUTH_TOKEN}`) return true;
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    return url.searchParams.get("token") === AUTH_TOKEN;
}

async function main(): Promise<void> {
    const ctrl = new SentinelMatterController(STORAGE_DIR);
    await ctrl.start();

    const eventClients = new Set<WebSocket>();
    const broadcastEvent = (ev: Record<string, unknown>) => {
        const text = JSON.stringify(ev);
        for (const ws of eventClients) {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(text);
            }
        }
    };

    ctrl.onEvent(broadcastEvent);
    ctrl.bleHub.bridgesChanged.on(() => {
        broadcastEvent({
            type: "ble.bridges_changed",
            bridges: ctrl.bleHub.listBridges(),
        });
    });

    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
            const pathname = url.pathname;
            const method = req.method || "GET";

            if (method === "GET" && pathname === "/health") {
                const nodes = await ctrl.listNodes();
                sendJson(res, 200, {
                    ok: true,
                    ready: ctrl.isReady,
                    node_count: nodes.length,
                    ble_bridges: ctrl.bleHub.listBridges(),
                    storage_dir: STORAGE_DIR,
                });
                return;
            }

            if (!isAuthorized(req)) {
                sendJson(res, 401, { error: "unauthorized" });
                return;
            }

            if (method === "GET" && pathname === "/nodes") {
                const nodes = await ctrl.listNodes();
                sendJson(res, 200, { nodes });
                return;
            }

            if (method === "POST" && pathname === "/decode") {
                const body = await readJsonBody(req);
                const decoded = decodeMatterPairingCode(String(body.pairing_code || ""));
                sendJson(res, 200, decoded);
                return;
            }

            if (method === "POST" && pathname === "/commission") {
                const body = await readJsonBody(req);
                const pairingCode = String(body.pairing_code || "").trim();
                if (!pairingCode) {
                    sendJson(res, 400, { error: "pairing_code is required" });
                    return;
                }
                const job = ctrl.startCommissionJob({
                    pairing_code: pairingCode,
                    wifi_ssid:
                        typeof body.wifi_ssid === "string" ? body.wifi_ssid : undefined,
                    wifi_password:
                        typeof body.wifi_password === "string" ? body.wifi_password : undefined,
                    name: typeof body.name === "string" ? body.name : undefined,
                    room_name:
                        typeof body.room_name === "string" ? body.room_name : undefined,
                    prefer_ble:
                        typeof body.prefer_ble === "boolean" ? body.prefer_ble : undefined,
                });
                sendJson(res, 202, job);
                return;
            }

            const jobMatch = pathname.match(/^\/commission\/([^/]+)$/);
            if (method === "GET" && jobMatch?.[1]) {
                const job = ctrl.getJob(decodeURIComponent(jobMatch[1]));
                if (!job) {
                    sendJson(res, 404, { error: "commission job not found" });
                    return;
                }
                sendJson(res, 200, job);
                return;
            }

            const cmdMatch = pathname.match(/^\/nodes\/([^/]+)\/command$/);
            if (method === "POST" && cmdMatch?.[1]) {
                const nodeId = decodeURIComponent(cmdMatch[1]);
                const body = await readJsonBody(req);
                const command = String(body.command || "");
                const input =
                    body.input && typeof body.input === "object"
                        ? (body.input as Record<string, unknown>)
                        : {};
                const patch = await ctrl.executeNodeCommand(nodeId, command, input);
                sendJson(res, 200, { ok: true, state_patch: patch });
                return;
            }

            const nodeDeleteMatch = pathname.match(/^\/nodes\/([^/]+)$/);
            if (method === "DELETE" && nodeDeleteMatch?.[1]) {
                const nodeId = decodeURIComponent(nodeDeleteMatch[1]);
                await ctrl.removeNode(nodeId);
                sendJson(res, 200, { ok: true, removed: nodeId });
                return;
            }

            sendJson(res, 404, { error: "not found" });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            sendJson(res, 500, { error: msg });
        }
    });

    const bleWss = new WebSocketServer({ noServer: true });
    const eventsWss = new WebSocketServer({ noServer: true });

    bleWss.on("connection", (ws) => {
        ctrl.bleHub.attachBridgeSocket(ws);
    });

    eventsWss.on("connection", (ws) => {
        eventClients.add(ws);
        ws.send(
            JSON.stringify({
                type: "hello",
                ready: ctrl.isReady,
                ble_bridges: ctrl.bleHub.listBridges(),
            }),
        );
        ws.on("close", () => {
            eventClients.delete(ws);
        });
    });

    server.on("upgrade", (req, socket, head) => {
        if (!isAuthorized(req)) {
            socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
            socket.destroy();
            return;
        }
        const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
        if (url.pathname === "/ble") {
            bleWss.handleUpgrade(req, socket, head, (ws) => {
                bleWss.emit("connection", ws, req);
            });
            return;
        }
        if (url.pathname === "/events") {
            eventsWss.handleUpgrade(req, socket, head, (ws) => {
                eventsWss.emit("connection", ws, req);
            });
            return;
        }
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
    });

    server.listen(PORT, HOST, () => {
        console.log(
            `[sentinel-matter] Matter 1.4 controller listening on http://${HOST}:${PORT} (storage: ${STORAGE_DIR})`,
        );
    });

    const shutdown = async () => {
        console.log("[sentinel-matter] Shutting down…");
        server.close();
        await ctrl.stop();
        process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
}

void main().catch((err) => {
    console.error("[sentinel-matter] Fatal startup error:", err);
    process.exit(1);
});
