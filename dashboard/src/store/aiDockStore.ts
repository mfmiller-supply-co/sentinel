import { create } from "zustand";

export interface AiDockTab {
    id: string;
    sessionId: string | null;
    title: string;
}

interface AiDockState {
    open: boolean;
    wide: boolean;
    includePageContext: boolean;
    tabs: AiDockTab[];
    activeTabId: string;
    streamingTabIds: Record<string, boolean>;
    openChat: () => void;
    closeChat: () => void;
    toggleChat: () => void;
    toggleWide: () => void;
    setIncludePageContext: (v: boolean) => void;
    selectTab: (tabId: string) => void;
    openNewTab: (title?: string) => string;
    openSessionInTab: (sessionId: string, title: string) => void;
    closeTab: (tabId: string) => void;
    bindTabSession: (tabId: string, sessionId: string, title?: string) => void;
    setTabStreaming: (tabId: string, streaming: boolean) => void;
}

const STORAGE_KEY = "sentinel_desktop_ai_dock_v1";

function makeTabId(): string {
    return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

interface PersistedDock {
    wide?: boolean;
    includePageContext?: boolean;
    tabs?: AiDockTab[];
    activeTabId?: string;
}

function loadInitial(): {
    wide: boolean;
    includePageContext: boolean;
    tabs: AiDockTab[];
    activeTabId: string;
} {
    const fallbackTab: AiDockTab = { id: "tab-default", sessionId: null, title: "New chat" };
    if (typeof window === "undefined") {
        return { wide: false, includePageContext: true, tabs: [fallbackTab], activeTabId: fallbackTab.id };
    }
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            return {
                wide: false,
                includePageContext: true,
                tabs: [fallbackTab],
                activeTabId: fallbackTab.id,
            };
        }
        const parsed = JSON.parse(raw) as PersistedDock;
        const tabs = Array.isArray(parsed.tabs)
            ? parsed.tabs
                  .filter(
                      (t): t is AiDockTab =>
                          Boolean(t) && typeof t.id === "string" && typeof t.title === "string",
                  )
                  .slice(0, 6)
            : [];
        const safeTabs = tabs.length > 0 ? tabs : [fallbackTab];
        const activeTabId =
            typeof parsed.activeTabId === "string" && safeTabs.some((t) => t.id === parsed.activeTabId)
                ? parsed.activeTabId
                : (safeTabs[0]?.id ?? fallbackTab.id);
        return {
            wide: Boolean(parsed.wide),
            includePageContext: parsed.includePageContext !== false,
            tabs: safeTabs,
            activeTabId,
        };
    } catch {
        return { wide: false, includePageContext: true, tabs: [fallbackTab], activeTabId: fallbackTab.id };
    }
}

function persistState(state: Pick<AiDockState, "wide" | "includePageContext" | "tabs" | "activeTabId">) {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({
                wide: state.wide,
                includePageContext: state.includePageContext,
                tabs: state.tabs,
                activeTabId: state.activeTabId,
            }),
        );
    } catch {
        // Ignore storage quota / private mode failures
    }
}

const initial = loadInitial();

export const useAiDockStore = create<AiDockState>((set, get) => ({
    open: false,
    wide: initial.wide,
    includePageContext: initial.includePageContext,
    tabs: initial.tabs,
    activeTabId: initial.activeTabId,
    streamingTabIds: {},

    openChat: () => set({ open: true }),
    closeChat: () => set({ open: false }),
    toggleChat: () => set((s) => ({ open: !s.open })),
    toggleWide: () =>
        set((s) => {
            const next = { ...s, wide: !s.wide };
            persistState(next);
            return { wide: next.wide };
        }),
    setIncludePageContext: (v) =>
        set((s) => {
            const next = { ...s, includePageContext: v };
            persistState(next);
            return { includePageContext: v };
        }),

    selectTab: (tabId) =>
        set((s) => {
            if (!s.tabs.some((t) => t.id === tabId)) return s;
            const next = { ...s, activeTabId: tabId, open: true };
            persistState(next);
            return { activeTabId: tabId, open: true };
        }),

    openNewTab: (title = "New chat") => {
        const s = get();
        const id = makeTabId();
        const trimmed = s.tabs.length >= 6 ? s.tabs.slice(1) : s.tabs;
        const nextTabs = [...trimmed, { id, sessionId: null, title }];
        const next = { ...s, tabs: nextTabs, activeTabId: id, open: true };
        persistState(next);
        set({ tabs: nextTabs, activeTabId: id, open: true });
        return id;
    },

    openSessionInTab: (sessionId, title) =>
        set((s) => {
            const existing = s.tabs.find((t) => t.sessionId === sessionId);
            if (existing) {
                const next = { ...s, activeTabId: existing.id, open: true };
                persistState(next);
                return { activeTabId: existing.id, open: true };
            }
            const id = makeTabId();
            const trimmed = s.tabs.length >= 6 ? s.tabs.slice(1) : s.tabs;
            const nextTabs = [...trimmed, { id, sessionId, title: title || "Chat" }];
            const next = { ...s, tabs: nextTabs, activeTabId: id, open: true };
            persistState(next);
            return { tabs: nextTabs, activeTabId: id, open: true };
        }),

    closeTab: (tabId) =>
        set((s) => {
            const remaining = s.tabs.filter((t) => t.id !== tabId);
            if (remaining.length === 0) {
                const fresh: AiDockTab = { id: makeTabId(), sessionId: null, title: "New chat" };
                const next = { ...s, tabs: [fresh], activeTabId: fresh.id, open: false };
                persistState(next);
                return { tabs: [fresh], activeTabId: fresh.id, open: false };
            }
            const nextActive =
                s.activeTabId === tabId
                    ? (remaining[remaining.length - 1]?.id ?? remaining[0]!.id)
                    : s.activeTabId;
            const next = { ...s, tabs: remaining, activeTabId: nextActive };
            persistState(next);
            return { tabs: remaining, activeTabId: nextActive };
        }),

    bindTabSession: (tabId, sessionId, title) =>
        set((s) => {
            const nextTabs = s.tabs.map((t) =>
                t.id === tabId
                    ? {
                          ...t,
                          sessionId,
                          title: title && title.trim() ? title.trim() : t.title,
                      }
                    : t,
            );
            const next = { ...s, tabs: nextTabs };
            persistState(next);
            return { tabs: nextTabs };
        }),

    setTabStreaming: (tabId, streaming) =>
        set((s) => ({
            streamingTabIds: {
                ...s.streamingTabIds,
                [tabId]: streaming,
            },
        })),
}));
