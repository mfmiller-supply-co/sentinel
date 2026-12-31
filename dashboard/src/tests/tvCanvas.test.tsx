import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CalmAmbientHouseLayout } from "../components/tv/CalmAmbientHouseLayout";
import { GolfLeaderboardLayout } from "../components/tv/GolfLeaderboardLayout";
import { SportsGamecastLayout } from "../components/tv/SportsGamecastLayout";
import { TvStatusStrip } from "../components/tv/TvStatusStrip";
import type { TvCanvasPayload } from "../api/tvApi";

afterEach(cleanup);

const baseCanvas: TvCanvasPayload = {
    room_slug: "living-room",
    display_name: "Living Room",
    node_connected: true,
    active_state: "commercial_active",
    audio_armed: true,
    auto_return_ready: true,
    commercial_elapsed_secs: 42,
    max_commercial_secs: 270,
    layout: "golf_leaderboard",
    action_mode: "smart_swap",
    active_profile_name: "PGA Tour → Leaderboard",
    detected_program: {
        title: "The Masters Tournament",
        sport: "golf",
        league: "PGA",
        teams: [],
        event_id: "401580340",
        network: "CBS",
        confidence: 0.94,
        raw_transcript_snippet: null,
        identified_at: "2026-12-30T20:00:00Z",
    },
    dormant_reason: null,
    snoozed_until: null,
    golf_leaderboard: {
        event_id: "401580340",
        tournament: "The Masters Tournament",
        status: "Final Round",
        round: "Round 4",
        cut_line: "Projected Cut: +2",
        players: [
            {
                position: "1",
                player: "Scottie Scheffler",
                score: "-11",
                thru: "14",
                today: "-3",
                featured: true,
            },
        ],
        updated_at: "2026-12-30T20:00:00Z",
    },
    active_game: {
        event_id: "401671889",
        league: "NFL",
        sport: "football",
        status: "4:12 - 3rd",
        clock: "04:12",
        period: "Q3",
        away_team: "Chiefs",
        away_abbr: "KC",
        away_score: "17",
        home_team: "Eagles",
        home_abbr: "PHI",
        home_score: "24",
        home_win_prob: 0.64,
        summary: "Pass complete for 18 yards.",
        broadcast: "FOX",
        is_live: true,
    },
    league_ticker: [
        {
            league: "NBA",
            event_id: "nba-1",
            label: "BOS 102 - PHI 99",
            status: "Q4 2:10",
            is_live: true,
        },
    ],
    weather: {
        temp_f: 44,
        condition: "Clear",
        high_f: 51,
        low_f: 33,
        location_label: "Home",
    },
    recent_camera_motion: {
        camera_name: "Front Door",
        event_label: "Package delivered",
        thumbnail_url: "/api/v1/resources/cam-1/snapshot",
        occurred_at: "2026-12-30T19:55:00Z",
    },
    household_status_label: "All Systems Quiet",
    updated_at: "2026-12-30T20:00:00Z",
};

describe("Sentinel TV 10-Foot 4K Intermission Layouts", () => {
    it("renders golf leaderboard table, cut line, and bottom armed status strip", () => {
        render(
            <>
                <GolfLeaderboardLayout leaderboard={baseCanvas.golf_leaderboard} fallbackTitle="PGA Tour" />
                <TvStatusStrip canvas={baseCanvas} elapsedSecs={42} streamConnected />
            </>,
        );

        expect(screen.getAllByText("The Masters Tournament").length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText("Scottie Scheffler").length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText(/Projected Cut: \+2/)).toBeInTheDocument();
        expect(screen.getByText("Returning automatically when your show resumes · 0:42")).toBeInTheDocument();
    });

    it("renders sports gamecast matchup scoreboard, win probability, and ticker", () => {
        render(
            <SportsGamecastLayout
                game={baseCanvas.active_game}
                ticker={baseCanvas.league_ticker}
                fallbackTitle="NFL"
            />,
        );

        expect(screen.getByText("Chiefs at Eagles")).toBeInTheDocument();
        expect(screen.getByText("Pass complete for 18 yards.")).toBeInTheDocument();
        expect(screen.getByText("BOS 102 - PHI 99")).toBeInTheDocument();
    });

    it("renders calm ambient house weather, status pill, and recent camera motion", () => {
        render(
            <CalmAmbientHouseLayout
                weather={baseCanvas.weather}
                recentMotion={baseCanvas.recent_camera_motion}
                householdStatus={baseCanvas.household_status_label}
                roomName="Living Room"
            />,
        );

        expect(screen.getByText("All Systems Quiet")).toBeInTheDocument();
        expect(screen.getByText("Front Door")).toBeInTheDocument();
        expect(screen.getByText("Package delivered")).toBeInTheDocument();
    });
});
