import type { Resource } from "../api/client";

export interface BulbWifiInfo {
    ssid: string;
    network: string;
    vlan: number | null;
    signalDbm: number | null;
    isIot: boolean;
    ip: string;
    displayLabel: string;
}

export interface UniFiClientWifiMap {
    byMac: Map<string, BulbWifiInfo>;
    byIp: Map<string, BulbWifiInfo>;
}

export function normalizeMacHex(raw: string): string {
    return raw.toLowerCase().replace(/[^0-9a-f]/g, "");
}

function inferIsIot(ssid: string, network: string, vlan: number | null): boolean {
    const combined = `${ssid} ${network}`.toLowerCase();
    if (
        combined.includes("iot") ||
        combined.includes("smart") ||
        combined.includes("vlan") ||
        combined.includes("not")
    ) {
        return true;
    }
    return vlan !== null && vlan > 1;
}

/**
 * Extracts a live MAC & IP -> Wi-Fi SSID / VLAN lookup map from UniFi Network gateway
 * resources' `state.active_clients` array so smart-home bulbs immediately show which
 * network they are connected to.
 */
export function extractUniFiClientWifiMap(resources: Resource[]): UniFiClientWifiMap {
    const byMac = new Map<string, BulbWifiInfo>();
    const byIp = new Map<string, BulbWifiInfo>();

    for (const r of resources) {
        const st =
            typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
        if (!Array.isArray(st.active_clients)) continue;

        for (const raw of st.active_clients) {
            if (!raw || typeof raw !== "object") continue;
            const c = raw as Record<string, unknown>;
            const ssid = typeof c.essid === "string" ? c.essid.trim() : "";
            const network = typeof c.network === "string" ? c.network.trim() : "";
            if (!ssid && !network) continue;

            const vlan = typeof c.vlan === "number" && Number.isFinite(c.vlan) ? c.vlan : null;
            const signalDbm = typeof c.signal === "number" && Number.isFinite(c.signal) ? c.signal : null;
            const ip = typeof c.ip === "string" ? c.ip.trim() : "";
            const displayLabel = ssid || network;
            const info: BulbWifiInfo = {
                ssid,
                network,
                vlan,
                signalDbm,
                isIot: inferIsIot(ssid, network, vlan),
                ip,
                displayLabel,
            };

            if (typeof c.mac === "string") {
                const norm = normalizeMacHex(c.mac);
                if (norm.length === 12) {
                    byMac.set(norm, info);
                }
            }
            if (ip) {
                byIp.set(ip, info);
            }
        }
    }

    return { byMac, byIp };
}

/**
 * Resolves a bulb's live Wi-Fi SSID / VLAN by matching UniFi `active_clients` first
 * (by MAC/serial or IP), falling back to backend-persisted `metadata.wifi_ssid` / `wifi_network`.
 */
export function resolveBulbWifiInfo(
    target: {
        serial?: string;
        ip?: string;
        metadata?: Record<string, unknown>;
        state?: Record<string, unknown>;
    },
    wifiMap: UniFiClientWifiMap,
): BulbWifiInfo | null {
    const meta = target.metadata ?? {};
    const st = target.state ?? {};

    const rawSerial = target.serial ?? (typeof meta.lifx_serial === "string" ? meta.lifx_serial : "");
    const serialHex = normalizeMacHex(rawSerial);
    const ip =
        (target.ip && target.ip.trim()) ||
        (typeof meta.lifx_ip === "string" ? meta.lifx_ip.trim() : "") ||
        (typeof st.ip === "string" ? st.ip.trim() : "");

    if (serialHex.length === 12) {
        const hit = wifiMap.byMac.get(serialHex);
        if (hit) return hit;
    }
    if (ip) {
        const hit = wifiMap.byIp.get(ip);
        if (hit) return hit;
    }

    const savedSsid =
        (typeof meta.wifi_ssid === "string" && meta.wifi_ssid.trim()) ||
        (typeof st.wifi_ssid === "string" && st.wifi_ssid.trim()) ||
        "";
    const savedNet =
        (typeof meta.wifi_network === "string" && meta.wifi_network.trim()) ||
        (typeof st.wifi_network === "string" && st.wifi_network.trim()) ||
        "";
    if (!savedSsid && !savedNet) return null;

    const savedVlan =
        typeof meta.wifi_vlan === "number" && Number.isFinite(meta.wifi_vlan) ? meta.wifi_vlan : null;
    const savedSignal =
        typeof meta.wifi_signal_dbm === "number" && Number.isFinite(meta.wifi_signal_dbm)
            ? meta.wifi_signal_dbm
            : null;

    return {
        ssid: savedSsid,
        network: savedNet,
        vlan: savedVlan,
        signalDbm: savedSignal,
        isIot: inferIsIot(savedSsid, savedNet, savedVlan),
        ip,
        displayLabel: savedSsid || savedNet,
    };
}
