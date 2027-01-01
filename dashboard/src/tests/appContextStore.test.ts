import { beforeEach, describe, expect, it } from "vitest";
import { buildContextFingerprint, useAppContextStore } from "../store/appContextStore";

describe("appContextStore", () => {
    beforeEach(() => {
        useAppContextStore.setState({
            currentRoute: "",
            spatialRoute: "",
            pageLabel: "",
            entity: null,
            dismissedContextKey: null,
        });
    });

    it("starts empty and returns null active payload when opened directly on /assistant", () => {
        useAppContextStore.getState().syncRoute("/assistant", "Assistant");

        const state = useAppContextStore.getState();
        expect(state.currentRoute).toBe("/assistant");
        expect(state.spatialRoute).toBe("");
        expect(state.getActivePayload()).toBeNull();
        expect(state.getDockPayload("/assistant", "Assistant")).toEqual({
            route: "/assistant",
            page_label: "Assistant",
            entity: undefined,
        });
    });

    it("preserves spatialRoute, pageLabel, and active entity when navigating to /assistant or /ai-api", () => {
        const store = useAppContextStore.getState();
        store.syncRoute("/house/assets/hvac-1", "House Operations");
        store.setEntity({
            kind: "house_asset",
            id: "hvac-1",
            label: "Main Furnace",
            subtitle: "Basement",
            metadata: { system_id: "hvac", category: "heating" },
        });

        store.syncRoute("/assistant", "Assistant");
        expect(useAppContextStore.getState().currentRoute).toBe("/assistant");
        expect(useAppContextStore.getState().spatialRoute).toBe("/house/assets/hvac-1");
        expect(useAppContextStore.getState().getActivePayload()).toEqual({
            route: "/house/assets/hvac-1",
            page_label: "House Operations",
            entity: {
                kind: "house_asset",
                id: "hvac-1",
                label: "Main Furnace",
                subtitle: "Basement",
                metadata: { system_id: "hvac", category: "heating" },
            },
        });

        store.syncRoute("/ai-api", "AI API");
        expect(useAppContextStore.getState().spatialRoute).toBe("/house/assets/hvac-1");
        expect(useAppContextStore.getState().entity?.id).toBe("hvac-1");
    });

    it("clears previous entity when navigating to another non-assistant route", () => {
        const store = useAppContextStore.getState();
        store.syncRoute("/security", "Cameras & Security");
        store.setEntity({
            kind: "camera",
            id: "cam-front",
            label: "Front Door",
            subtitle: "Live",
        });

        store.syncRoute("/lights", "Lights & Scenes");
        const next = useAppContextStore.getState();
        expect(next.spatialRoute).toBe("/lights");
        expect(next.pageLabel).toBe("Lights & Scenes");
        expect(next.entity).toBeNull();
    });

    it("hides active payload on dismissChip without breaking getDockPayload, and restores on context change", () => {
        const store = useAppContextStore.getState();
        store.syncRoute("/telemetry", "Telemetry");
        store.setEntity({
            kind: "telemetry_section",
            id: "power",
            label: "Power & UPS",
        });

        store.dismissChip();
        expect(useAppContextStore.getState().dismissedContextKey).toBe(
            buildContextFingerprint("/telemetry", {
                kind: "telemetry_section",
                id: "power",
                label: "Power & UPS",
            }),
        );
        expect(useAppContextStore.getState().getActivePayload()).toBeNull();

        // Dock payload remains active even after /assistant chip dismissal
        expect(useAppContextStore.getState().getDockPayload("/telemetry", "Telemetry")).toEqual({
            route: "/telemetry",
            page_label: "Telemetry",
            entity: {
                kind: "telemetry_section",
                id: "power",
                label: "Power & UPS",
            },
        });

        // Switching to a new entity automatically restores chip visibility
        store.setEntity({
            kind: "telemetry_section",
            id: "compute",
            label: "Compute Hosts",
        });
        expect(useAppContextStore.getState().dismissedContextKey).toBeNull();
        expect(useAppContextStore.getState().getActivePayload()?.entity?.id).toBe("compute");

        // Explicit dismiss + restoreChip
        store.dismissChip();
        expect(useAppContextStore.getState().getActivePayload()).toBeNull();
        store.restoreChip();
        expect(useAppContextStore.getState().getActivePayload()?.entity?.id).toBe("compute");
    });
});
