import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type CameraQualityPref = "mobile" | "hd";

export interface WeatherLocationPref {
    label: string;
    latitude: number;
    longitude: number;
    unit: "F" | "C";
}

interface UiState {
    // Persisted preferences (survive iPad kiosk reload & sessions)
    sidebarRail: boolean;
    kioskMode: boolean;
    systemNavExpanded: boolean;
    cameraQuality: CameraQualityPref;
    cameraTimelineHours: number;
    cameraMutedDefault: boolean;
    weatherLocation: WeatherLocationPref | null;

    // Ephemeral global shell overlays (excluded from persistence)
    paletteOpen: boolean;
    shortcutsOpen: boolean;
    mobileMenuOpen: boolean;
    workspaceEditMode: boolean;

    // Actions
    setSidebarRail: (rail: boolean) => void;
    toggleSidebarRail: () => void;
    setKioskMode: (kiosk: boolean) => void;
    toggleKioskMode: () => void;
    setSystemNavExpanded: (expanded: boolean) => void;
    toggleSystemNav: () => void;
    setCameraQuality: (quality: CameraQualityPref) => void;
    toggleCameraQuality: () => void;
    setCameraTimelineHours: (hours: number) => void;
    setCameraMutedDefault: (muted: boolean) => void;
    setWeatherLocation: (loc: WeatherLocationPref | null) => void;

    setPaletteOpen: (open: boolean) => void;
    togglePalette: () => void;
    setShortcutsOpen: (open: boolean) => void;
    toggleShortcuts: () => void;
    setMobileMenuOpen: (open: boolean) => void;
    setWorkspaceEditMode: (editing: boolean) => void;
    toggleWorkspaceEditMode: () => void;
}

const defaultRail = typeof window !== "undefined" ? window.innerWidth < 1180 : false;
const defaultCameraQuality: CameraQualityPref =
    typeof window !== "undefined" && window.innerWidth >= 900 ? "hd" : "mobile";

const defaultWeatherLocation: WeatherLocationPref | null = null;

export const useUiStore = create<UiState>()(
    persist(
        (set) => ({
            sidebarRail: defaultRail,
            kioskMode: false,
            systemNavExpanded: false,
            cameraQuality: defaultCameraQuality,
            cameraTimelineHours: 6,
            cameraMutedDefault: true,
            weatherLocation: defaultWeatherLocation,

            paletteOpen: false,
            shortcutsOpen: false,
            mobileMenuOpen: false,
            workspaceEditMode: false,

            setSidebarRail: (sidebarRail) => set({ sidebarRail }),
            toggleSidebarRail: () => set((s) => ({ sidebarRail: !s.sidebarRail })),

            setKioskMode: (kioskMode) =>
                set((s) => ({
                    kioskMode,
                    sidebarRail: kioskMode ? true : s.sidebarRail,
                })),
            toggleKioskMode: () =>
                set((s) => {
                    const next = !s.kioskMode;
                    return {
                        kioskMode: next,
                        sidebarRail: next ? true : s.sidebarRail,
                    };
                }),

            setSystemNavExpanded: (systemNavExpanded) => set({ systemNavExpanded }),
            toggleSystemNav: () => set((s) => ({ systemNavExpanded: !s.systemNavExpanded })),

            setCameraQuality: (cameraQuality) => set({ cameraQuality }),
            toggleCameraQuality: () =>
                set((s) => ({ cameraQuality: s.cameraQuality === "hd" ? "mobile" : "hd" })),
            setCameraTimelineHours: (cameraTimelineHours) => set({ cameraTimelineHours }),
            setCameraMutedDefault: (cameraMutedDefault) => set({ cameraMutedDefault }),
            setWeatherLocation: (weatherLocation) => set({ weatherLocation }),

            setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
            togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),
            setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
            toggleShortcuts: () => set((s) => ({ shortcutsOpen: !s.shortcutsOpen })),
            setMobileMenuOpen: (mobileMenuOpen) => set({ mobileMenuOpen }),
            setWorkspaceEditMode: (workspaceEditMode) => set({ workspaceEditMode }),
            toggleWorkspaceEditMode: () => set((s) => ({ workspaceEditMode: !s.workspaceEditMode })),
        }),
        {
            name: "sentinel.ui.store.v1",
            storage: createJSONStorage(() => localStorage),
            partialize: (state) => ({
                sidebarRail: state.sidebarRail,
                kioskMode: state.kioskMode,
                systemNavExpanded: state.systemNavExpanded,
                cameraQuality: state.cameraQuality,
                cameraTimelineHours: state.cameraTimelineHours,
                cameraMutedDefault: state.cameraMutedDefault,
                weatherLocation: state.weatherLocation,
            }),
        },
    ),
);
