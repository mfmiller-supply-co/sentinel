import type { Resource } from "../api/client";

export interface BulbWifiInfo {
    ssid: string;
    network: string;
    vlan: number | null;
    signalDbm: number | null;
    isIot: boolean;
    overrideEnabled: boolean;
    overrideId: string;
    ip: string;
    displayLabel: string;
}

export interface UniFiNetworkOption {
    id: string;
    name: string;
    vlan: number | null;
    subnet: string;
    purpose: string;
    isDefault: boolean;
    isIot: boolean;
    isGuest: boolean;
}

export interface UniFiClientWifiMap {
    byMac: Map<string, BulbWifiInfo>;
    byIp: Map<string, BulbWifiInfo>;
}

export function normalizeMacHex(raw: string): string {
    return raw.toLowerCase().replace(/[^0-9a-f]/g, "");
}

function inferIsIot(ssid: string, network: string, vlan: number | null): boolean {
    const netLower = network.trim().toLowerCase();
    const combined = `${ssid} ${network}`.toLowerCase();
    if (
        combined.includes("iot") ||
        combined.includes("smart") ||
        combined.includes("vlan") ||
        netLower === "not" ||
        netLower.startsWith("not ")
    ) {
        return true;
    }
    return vlan !== null && vlan > 1;
}

function chooseDisplayLabel(ssid: string, network: string, vlan: number | null): string {
    const netClean = network.trim();
    const netLower = netClean.toLowerCase();
    // When UniFi places a client onto a specific VLAN (e.g. IoT, NoT, Sec, Guest),
    // show that VLAN name prominently even if the physical SSID is still the main Wi-Fi!
    if (netClean && netLower !== "default" && netLower !== "lan") {
        return netClean;
    }
    if (vlan !== null && vlan > 1) {
        return `VLAN ${vlan}`;
    }
    return ssid || netClean;
}

/**
 * Extracts all LAN/VLAN Virtual Networks from the UniFi Network gateway resource (`state.networks`).
 */
export function extractUniFiNetworks(resources: Resource[]): UniFiNetworkOption[] {
    const seen = new Set<string>();
    const out: UniFiNetworkOption[] = [];

    for (const r of resources) {
        const st =
            typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
        if (!Array.isArray(st.networks)) continue;

        for (const raw of st.networks) {
            if (!raw || typeof raw !== "object") continue;
            const n = raw as Record<string, unknown>;
            const id = typeof n.id === "string" ? n.id.trim() : "";
            const name = typeof n.name === "string" ? n.name.trim() : "";
            if (!id || !name || seen.has(id)) continue;
            seen.add(id);
            const vlan = typeof n.vlan === "number" && Number.isFinite(n.vlan) ? n.vlan : null;
            out.push({
                id,
                name,
                vlan,
                subnet: typeof n.subnet === "string" ? n.subnet.trim() : "",
                purpose: typeof n.purpose === "string" ? n.purpose : "corporate",
                isDefault: n.is_default === true,
                isIot: n.is_iot === true,
                isGuest: n.is_guest === true,
            });
        }
    }

    return out;
}

/**
 * Extracts a live MAC & IP -> Wi-Fi SSID / VLAN lookup map from UniFi Network gateway
 * resources' `state.active_clients` array so smart-home bulbs immediately show which
 * network / VLAN they are connected to.
 */
export function extractUniFiClientWifiMap(resources: Resource[]): UniFiClientWifiMap {
    const byMac = new Map<string, BulbWifiInfo>();
    const byIp = new Map<string, BulbWifiInfo>();
    const networks = extractUniFiNetworks(resources);
    const netById = new Map(networks.map((n) => [n.id, n]));
    const netByVlan = new Map(networks.filter((n) => n.vlan !== null).map((n) => [n.vlan as number, n]));

    for (const r of resources) {
        const st =
            typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
        if (!Array.isArray(st.active_clients)) continue;

        for (const raw of st.active_clients) {
            if (!raw || typeof raw !== "object") continue;
            const c = raw as Record<string, unknown>;
            const ssid = typeof c.essid === "string" ? c.essid.trim() : "";
            const rawNetwork = typeof c.network === "string" ? c.network.trim() : "";
            const vlan = typeof c.vlan === "number" && Number.isFinite(c.vlan) ? c.vlan : null;
            const overrideEnabled = c.virtual_network_override_enabled === true;
            const overrideId =
                typeof c.virtual_network_override_id === "string" ? c.virtual_network_override_id.trim() : "";
            const matchedNet =
                (overrideEnabled && overrideId ? netById.get(overrideId) : undefined) ??
                (vlan !== null ? netByVlan.get(vlan) : undefined);
            const network = matchedNet?.name ?? rawNetwork;
            if (!ssid && !network) continue;

            const signalDbm = typeof c.signal === "number" && Number.isFinite(c.signal) ? c.signal : null;
            const ip = typeof c.ip === "string" ? c.ip.trim() : "";
            const resolvedVlan = matchedNet?.vlan ?? vlan;
            const info: BulbWifiInfo = {
                ssid,
                network,
                vlan: resolvedVlan,
                signalDbm,
                isIot: matchedNet ? matchedNet.isIot : inferIsIot(ssid, network, resolvedVlan),
                overrideEnabled,
                overrideId,
                ip,
                displayLabel: chooseDisplayLabel(ssid, network, resolvedVlan),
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
        overrideEnabled: false,
        overrideId: "",
        ip,
        displayLabel: chooseDisplayLabel(savedSsid, savedNet, savedVlan),
    };
}
