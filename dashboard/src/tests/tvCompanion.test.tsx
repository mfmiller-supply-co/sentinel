import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TvPrecisionPanel } from "../components/tv/TvPrecisionPanel";
import { TvSwitchHistoryFeed } from "../components/tv/TvSwitchHistoryFeed";
import type { TvSwitchActivityItem, TvTrainingSummary } from "../api/tvApi";

afterEach(cleanup);

const sampleActivity: TvSwitchActivityItem[] = [
    {
        event_id: "ev-1",
        room_slug: "living-room",
        room_name: "Living Room",
        event_type: "tv.commercial.started",
        program_title: "The Masters Tournament",
        action_label: "Switched for commercial break",
        reason: "commercial_confirmed",
        confidence: 0.91,
        duration_secs: 134,
        verdict: null,
        rateable: true,
        occurred_at: "2026-12-31T18:10:00Z",
    },
    {
        event_id: "ev-2",
        room_slug: "living-room",
        room_name: "Living Room",
        event_type: "tv.commercial.ended",
        program_title: "Chiefs at Eagles",
        action_label: "Returned to your show",
        reason: "program_resumed",
        confidence: 0.88,
        duration_secs: 95,
        verdict: "thumbs_up",
        rateable: true,
        occurred_at: "2026-12-31T17:45:00Z",
    },
];

const sampleTraining: TvTrainingSummary = {
    room_slug: "living-room",
    model: {
        room_slug: "living-room",
        version: 6,
        weights: [1.6, 1.8, 1.1, 0.8, 1.7, 3.2, 0.25, 0.45],
        bias: -1.65,
        enter_threshold: 0.64,
        exit_threshold: 0.42,
        true_positives: 11,
        false_positives: 1,
        false_negatives: 0,
        updated_at: "2026-12-31T18:15:00Z",
    },
    precision_pct: 91.66,
    total_rated: 12,
    learned_fingerprints_count: 14,
    ad_seconds_saved_today: 495,
    switches_today: 5,
    signals: [
        { label: "Known Ad Fingerprints", importance_pct: 100, weight: 3.2 },
        { label: "Loudness Jump", importance_pct: 56, weight: 1.8 },
        { label: "Spoken Ad Cues", importance_pct: 53, weight: 1.7 },
    ],
};

describe("Sentinel TV Companion App Training Components", () => {
    it("renders recent switch history and triggers thumbs-up and thumbs-down callbacks", () => {
        const onRate = vi.fn();
        render(
            <TvSwitchHistoryFeed
                items={sampleActivity}
                isLoading={false}
                ratingEventId={null}
                onRate={onRate}
            />,
        );

        expect(screen.getByText("The Masters Tournament")).toBeInTheDocument();
        expect(screen.getByText("2m 14s")).toBeInTheDocument();
        expect(screen.getByText("Confirmed good")).toBeInTheDocument();

        fireEvent.click(screen.getByLabelText("Thumbs up for The Masters Tournament"));
        expect(onRate).toHaveBeenCalledWith("ev-1", "thumbs_up");

        fireEvent.click(screen.getByLabelText("Thumbs down for The Masters Tournament"));
        expect(onRate).toHaveBeenCalledWith("ev-1", "thumbs_down");
    });

    it("renders precision stats, signal weights, and invokes model reset", () => {
        const onReset = vi.fn();
        render(
            <TvPrecisionPanel
                summary={sampleTraining}
                isLoading={false}
                resetting={false}
                onResetModel={onReset}
            />,
        );

        expect(screen.getByText("92%")).toBeInTheDocument();
        expect(screen.getByText("8m 15s")).toBeInTheDocument();
        expect(screen.getByText("Known Ad Fingerprints")).toBeInTheDocument();
        expect(screen.getByText(/Model v6/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: /Reset Model/i }));
        expect(onReset).toHaveBeenCalledTimes(1);
    });
});
