import { useEffect, useState } from "react";

export const NAV_SECTIONS: Array<{ title: string; ids: readonly string[] }> = [
    {
        title: "Home",
        ids: ["launcher", "house-twin", "security", "lights", "climate", "weather", "radar", "reader"],
    },
    {
        title: "House",
        ids: ["house", "automations", "stats", "network"],
    },
];

// Used by compact rail, horizontal topbar, and desktop dock skins so Assistant is always front-and-center.
export const PRIMARY_NAV_IDS = [
    "launcher",
    "house-twin",
    "assistant",
    "security",
    "lights",
    "climate",
    "weather",
    "radar",
    "reader",
    "house",
    "automations",
    "stats",
    "network",
] as const;

export const SECONDARY_NAV_IDS = [
    "appliances",
    "homekit",
    "system",
    "themes",
    "integrations",
    "activity",
    "ai-api",
    "trust",
    "runtime",
    "resources",
    "apps",
    "lab",
] as const;

export const SECONDARY_NAV_GROUPS: ReadonlyArray<{ label: string; ids: readonly string[] }> = [
    {
        label: "Home & Settings",
        ids: ["appliances", "homekit", "system", "themes"],
    },
    {
        label: "System",
        ids: ["integrations", "activity", "ai-api", "trust", "runtime", "resources"],
    },
    {
        label: "Personal",
        ids: ["apps", "lab"],
    },
];

export function useLiveClock(enabled: boolean): string {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        if (!enabled) return;
        const id = window.setInterval(() => setNow(new Date()), 15_000);
        return () => window.clearInterval(id);
    }, [enabled]);
    return now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
