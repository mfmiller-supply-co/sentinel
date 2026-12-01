import { describe, expect, it } from "vitest";
import {
    attachmentAvailabilityMeta,
    connectivityStatusMeta,
    equipmentStatusMeta,
    formatSpecValue,
    matchScopeMeta,
    verificationStatusMeta,
} from "../components/house/HouseShared";
import { NAV_ITEMS } from "../navigation/registry";
import { WIDGET_CATALOG } from "../widgets/registry";

describe("Sentinel House UI epistemic helpers & registrations", () => {
    it("keeps equipment status, connectivity, and attachment availability separate and honest", () => {
        expect(equipmentStatusMeta("needs_verification")).toEqual({
            label: "Needs Verification",
            tone: "warn",
        });
        expect(equipmentStatusMeta("documented").tone).toBe("info");
        expect(connectivityStatusMeta("not_connected")).toEqual({
            label: "Not Connected",
            tone: "neutral",
        });
        expect(attachmentAvailabilityMeta("root_unconfigured")).toEqual({
            label: "NAS Root Unconfigured",
            tone: "warn",
        });
        expect(attachmentAvailabilityMeta("ambiguous")).toEqual({
            label: "Ambiguous Match",
            tone: "warn",
        });
    });

    it("distinguishes family manuals from exact model manuals and preserves null specs as Unknown", () => {
        expect(matchScopeMeta("family_manual")).toEqual({
            label: "Family Manual",
            tone: "warn",
        });
        expect(matchScopeMeta("exact_model")).toEqual({
            label: "Exact Model Manual",
            tone: "info",
        });
        expect(verificationStatusMeta("label_reported_untraced").tone).toBe("warn");
        expect(verificationStatusMeta("likely_unverified").tone).toBe("warn");
        expect(formatSpecValue(null, "A")).toBe("Unknown");
        expect(formatSpecValue(4.5, "kW")).toBe("4.5 kW");
    });

    it("registers House navigation routes and the house_overview workspace widget", () => {
        expect(NAV_ITEMS.some((n) => n.path === "/house")).toBe(true);
        expect(NAV_ITEMS.some((n) => n.path === "/house/electrical")).toBe(true);
        expect(NAV_ITEMS.some((n) => n.path === "/house/manuals")).toBe(true);
        expect(WIDGET_CATALOG.some((w) => w.type === "house_overview")).toBe(true);
    });
});
