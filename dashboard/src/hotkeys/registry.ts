import { formatForDisplay, type Hotkey } from "@tanstack/react-hotkeys";

export type ShortcutScope = "global" | "workspace" | "reader" | "navigation";

export interface ShortcutDefinition {
    id: string;
    label: string;
    description: string;
    scope: ShortcutScope;
    defaultKey: Hotkey;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
    {
        id: "command_palette.open",
        label: "Open Command Palette",
        description: "Launch apps, search bookmarks, run commands, switch themes or workspaces",
        scope: "global",
        defaultKey: "Mod+K",
    },
    {
        id: "assistant.open",
        label: "Open Sentinel AI Assistant",
        description: "Jump straight to the agentic household chat from anywhere",
        scope: "global",
        defaultKey: "Mod+J",
    },
    {
        id: "shortcuts.help",
        label: "Show Keyboard Shortcuts",
        description: "Open keyboard shortcut reference and remapping panel",
        scope: "global",
        defaultKey: "Shift+/",
    },
    {
        id: "workspace.toggle_edit",
        label: "Toggle Workspace Edit Mode",
        description: "Switch between presentation mode and drag-and-drop layout editing",
        scope: "workspace",
        defaultKey: "Mod+E",
    },
    {
        id: "workspace.quick_add_widget",
        label: "Add Widget to Workspace",
        description: "Open the widget picker drawer in the active workspace",
        scope: "workspace",
        defaultKey: "Mod+Shift+A",
    },
    {
        id: "nav.workspace",
        label: "Go to Personal Workspace",
        description: "Return to your default launcher homepage",
        scope: "navigation",
        defaultKey: "Alt+1",
    },
    {
        id: "nav.apps",
        label: "Go to Apps & Bookmarks",
        description: "Manage registered applications, icons, and health checks",
        scope: "navigation",
        defaultKey: "Alt+2",
    },
    {
        id: "nav.reader",
        label: "Go to RSS Reader",
        description: "Open the dedicated RSS & Atom reading workspace",
        scope: "navigation",
        defaultKey: "Alt+3",
    },
    {
        id: "nav.themes",
        label: "Go to Theme Studio",
        description: "Browse IDE themes and edit semantic color tokens",
        scope: "navigation",
        defaultKey: "Alt+4",
    },
    {
        id: "nav.overview",
        label: "Go to Command Center",
        description: "Open household infrastructure overview & Apple Home status",
        scope: "navigation",
        defaultKey: "Alt+5",
    },
    {
        id: "nav.security",
        label: "Go to Security & Cameras",
        description: "Open live camera grid, doorbells, and detections",
        scope: "navigation",
        defaultKey: "Alt+6",
    },
    {
        id: "reader.next",
        label: "Next Article",
        description: "Select next article in RSS Reader",
        scope: "reader",
        defaultKey: "J",
    },
    {
        id: "reader.prev",
        label: "Previous Article",
        description: "Select previous article in RSS Reader",
        scope: "reader",
        defaultKey: "K",
    },
    {
        id: "reader.toggle_read",
        label: "Toggle Read / Unread",
        description: "Mark selected article as read or unread",
        scope: "reader",
        defaultKey: "M",
    },
    {
        id: "reader.toggle_save",
        label: "Save / Unsave Article",
        description: "Bookmark selected article for later",
        scope: "reader",
        defaultKey: "S",
    },
    {
        id: "reader.open_external",
        label: "Open Original Link",
        description: "Open selected article in a new browser tab",
        scope: "reader",
        defaultKey: "O",
    },
];

export type ShortcutOverrides = Record<string, Hotkey>;

export function resolveShortcutKey(id: string, overrides: ShortcutOverrides): Hotkey {
    const custom = overrides[id];
    if (custom) return custom;
    const def = SHORTCUT_DEFINITIONS.find((d) => d.id === id);
    return def ? def.defaultKey : "Mod+K";
}

export interface ShortcutConflict {
    hotkey: string;
    ids: string[];
}

export function detectShortcutConflicts(overrides: ShortcutOverrides): ShortcutConflict[] {
    const byKey = new Map<string, string[]>();
    for (const def of SHORTCUT_DEFINITIONS) {
        const key = String(resolveShortcutKey(def.id, overrides)).toUpperCase();
        const scopeKey = `${def.scope === "reader" ? "reader" : "app"}:${key}`;
        const list = byKey.get(scopeKey) ?? [];
        list.push(def.id);
        byKey.set(scopeKey, list);
    }
    const conflicts: ShortcutConflict[] = [];
    for (const [scopeKey, ids] of byKey.entries()) {
        if (ids.length > 1) {
            conflicts.push({ hotkey: scopeKey.split(":")[1] ?? scopeKey, ids });
        }
    }
    return conflicts;
}

export function formatShortcutLabel(hotkey: Hotkey): string {
    try {
        return formatForDisplay(hotkey);
    } catch {
        return String(hotkey);
    }
}

function isApplePlatform(): boolean {
    if (typeof navigator === "undefined") return true;
    const platform = navigator.platform || navigator.userAgent || "";
    return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/**
 * Splits a hotkey string (e.g. `"Mod+Shift+A"`) into discrete display keycap tokens
 * (`["⌘", "⇧", "A"]` on Apple platforms, `["Ctrl", "Shift", "A"]` elsewhere)
 * so UI components can render crisp individual `<kbd>` elements.
 */
export function formatShortcutParts(hotkey: Hotkey): string[] {
    const apple = isApplePlatform();
    const raw = String(hotkey).trim();
    if (!raw) return [];
    return raw
        .split("+")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((token) => {
            const lower = token.toLowerCase();
            switch (lower) {
                case "mod":
                    return apple ? "⌘" : "Ctrl";
                case "meta":
                case "cmd":
                case "command":
                    return apple ? "⌘" : "Win";
                case "control":
                case "ctrl":
                    return apple ? "⌃" : "Ctrl";
                case "alt":
                case "option":
                    return apple ? "⌥" : "Alt";
                case "shift":
                    return apple ? "⇧" : "Shift";
                case "escape":
                case "esc":
                    return "Esc";
                case "enter":
                case "return":
                    return "↵";
                case "space":
                    return "Space";
                case "backspace":
                    return apple ? "⌫" : "Bksp";
                case "arrowup":
                    return "↑";
                case "arrowdown":
                    return "↓";
                case "arrowleft":
                    return "←";
                case "arrowright":
                    return "→";
                default:
                    return token.length === 1 ? token.toUpperCase() : token;
            }
        });
}
