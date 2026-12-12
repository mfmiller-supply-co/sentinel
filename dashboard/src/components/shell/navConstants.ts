import { useEffect, useState } from "react";
import { NAV_GROUPS, type NavGroup, type NavItem } from "../../navigation/registry";

export const SIDEBAR_PRIMARY_GROUPS: ReadonlyArray<{ key: NavGroup; title: string }> = NAV_GROUPS.filter(
    (group) => group.key !== "system_admin",
);

export const RAIL_NAV_IDS = [
    "launcher",
    "house-twin",
    "assistant",
    "security",
    "lights",
    "climate",
    "appliances",
    "weather",
    "radar",
    "house",
    "automations",
    "stats",
    "network",
    "reader",
] as const;

export const TOPBAR_PRIMARY_IDS = [
    "launcher",
    "house-twin",
    "assistant",
    "security",
    "lights",
    "climate",
    "weather",
    "house",
    "network",
] as const;

export const TOPBAR_PRIMARY_ID_SET = new Set<string>(TOPBAR_PRIMARY_IDS);

export interface GroupedNavSection {
    key: NavGroup;
    title: string;
    items: NavItem[];
}

export function groupNavItems(
    items: readonly NavItem[],
    excludeIds?: ReadonlySet<string>,
): GroupedNavSection[] {
    return NAV_GROUPS.map((group) => ({
        key: group.key,
        title: group.title,
        items: items.filter(
            (item) =>
                !item.isSubRoute && item.group === group.key && (!excludeIds || !excludeIds.has(item.id)),
        ),
    })).filter((section) => section.items.length > 0);
}

export function useLiveClock(enabled: boolean): string {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        if (!enabled) return;
        const id = window.setInterval(() => setNow(new Date()), 15_000);
        return () => window.clearInterval(id);
    }, [enabled]);
    return now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
