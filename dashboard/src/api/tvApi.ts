import { apiFetch } from "./http";

export type TvPlaybackState =
    | "dormant"
    | "program_active"
    | "commercial_candidate"
    | "commercial_active"
    | "program_return_candidate";

export type TvActionMode = "smart_swap" | "auto_skip" | "auto_mute" | "calm_intermission" | "bypass";

export type TvIntermissionLayout =
    | "golf_leaderboard"
    | "sports_gamecast"
    | "multi_league_ticker"
    | "highlights_and_stats"
    | "calm_ambient_house";

export interface TvDetectedProgram {
    title: string;
    sport: string | null;
    league: string | null;
    teams: string[];
    event_id: string | null;
    network: string | null;
    confidence: number;
    raw_transcript_snippet: string | null;
    identified_at: string;
}

export interface TvShowProfile {
    id: string;
    name: string;
    priority: number;
    action_mode: TvActionMode;
    intermission_layout: TvIntermissionLayout;
    lighting_scene_on_ad: string | null;
    auto_skip_max_jumps: number;
    enabled: boolean;
}

export interface TvRoomSummary {
    id: string;
    room_slug: string;
    display_name: string;
    status: string;
    connected: boolean;
    active_state: TvPlaybackState;
    active_hdmi_input: string;
    muted: boolean;
    hdmi_primary_phys_addr: string;
    hdmi_intermission_phys_addr: string;
    detected_program: TvDetectedProgram | null;
    active_profile: TvShowProfile | null;
    dormant_reason: string | null;
    snoozed_until: string | null;
    last_seen_at: string;
}

export interface GolfPlayerRow {
    position: string;
    player: string;
    score: string;
    thru: string;
    today: string;
    featured: boolean;
}

export interface GolfLeaderboardView {
    event_id: string;
    tournament: string;
    status: string;
    round: string | null;
    cut_line: string | null;
    players: GolfPlayerRow[];
    updated_at: string;
}

export interface SportsGameView {
    event_id: string;
    league: string;
    sport: string;
    status: string;
    clock: string | null;
    period: string | null;
    away_team: string;
    away_abbr: string;
    away_score: string;
    home_team: string;
    home_abbr: string;
    home_score: string;
    home_win_prob: number | null;
    summary: string | null;
    broadcast: string | null;
    is_live: boolean;
}

export interface LeagueTickerItem {
    league: string;
    event_id: string;
    label: string;
    status: string;
    is_live: boolean;
}

export interface TvCanvasWeatherSummary {
    temp_f: number;
    condition: string;
    high_f: number | null;
    low_f: number | null;
    location_label: string | null;
}

export interface TvCameraMotionCard {
    camera_name: string;
    event_label: string;
    thumbnail_url: string;
    occurred_at: string;
}

export interface TvCanvasPayload {
    room_slug: string;
    display_name: string;
    node_connected: boolean;
    active_state: TvPlaybackState;
    audio_armed: boolean;
    auto_return_ready: boolean;
    commercial_elapsed_secs: number;
    max_commercial_secs: number;
    layout: TvIntermissionLayout;
    action_mode: TvActionMode;
    active_profile_name: string;
    detected_program: TvDetectedProgram | null;
    dormant_reason: string | null;
    snoozed_until: string | null;
    golf_leaderboard: GolfLeaderboardView | null;
    active_game: SportsGameView | null;
    league_ticker: LeagueTickerItem[];
    weather: TvCanvasWeatherSummary | null;
    recent_camera_motion: TvCameraMotionCard | null;
    household_status_label: string;
    updated_at: string;
}

export interface CanvasFetchResult {
    status: number;
    data: TvCanvasPayload | null;
}

export type TvFeedbackVerdict = "thumbs_up" | "thumbs_down" | "missed_ad";

export interface TvClassifierModel {
    room_slug: string;
    version: number;
    weights: number[];
    bias: number;
    enter_threshold: number;
    exit_threshold: number;
    true_positives: number;
    false_positives: number;
    false_negatives: number;
    updated_at: string;
}

export interface TvSwitchActivityItem {
    event_id: string;
    room_slug: string;
    room_name: string;
    event_type: string;
    program_title: string | null;
    action_label: string;
    reason: string;
    confidence: number;
    duration_secs: number | null;
    verdict: TvFeedbackVerdict | null;
    rateable: boolean;
    occurred_at: string;
}

export interface TvSignalWeightView {
    label: string;
    importance_pct: number;
    weight: number;
}

export interface TvTrainingSummary {
    room_slug: string;
    model: TvClassifierModel;
    precision_pct: number | null;
    total_rated: number;
    learned_fingerprints_count: number;
    ad_seconds_saved_today: number;
    switches_today: number;
    signals: TvSignalWeightView[];
}

export const tvApi = {
    listRooms: (): Promise<TvRoomSummary[]> => apiFetch<TvRoomSummary[]>("/api/v1/tv/rooms"),

    listProfiles: (): Promise<TvShowProfile[]> => apiFetch<TvShowProfile[]>("/api/v1/tv/profiles"),

    assignProfile: (roomSlug: string, profile: string): Promise<TvShowProfile> =>
        apiFetch<TvShowProfile>(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/profile`, {
            method: "POST",
            body: JSON.stringify({ profile }),
        }),

    returnToTv: (roomSlug: string): Promise<unknown> =>
        apiFetch(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/override`, {
            method: "POST",
            body: JSON.stringify({ action: "return_to_tv" }),
        }),

    forceIntermission: (roomSlug: string): Promise<unknown> =>
        apiFetch(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/override`, {
            method: "POST",
            body: JSON.stringify({ action: "force_intermission" }),
        }),

    snoozeRoom: (roomSlug: string, minutes = 120): Promise<unknown> =>
        apiFetch(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/override`, {
            method: "POST",
            body: JSON.stringify({ action: "snooze", minutes }),
        }),

    clearSnooze: (roomSlug: string): Promise<unknown> =>
        apiFetch(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/override`, {
            method: "POST",
            body: JSON.stringify({ action: "clear_snooze" }),
        }),

    markCommercial: (roomSlug: string, seconds = 5, label?: string): Promise<unknown> =>
        apiFetch(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/mark-commercial`, {
            method: "POST",
            body: JSON.stringify({ seconds, label }),
        }),

    markFalsePositive: (roomSlug: string): Promise<unknown> =>
        apiFetch(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/false-positive`, {
            method: "POST",
        }),

    getCanvas: async (roomSlug: string): Promise<CanvasFetchResult> => {
        const resp = await fetch(`/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/canvas`, {
            credentials: "same-origin",
        });
        if (!resp.ok) {
            return { status: resp.status, data: null };
        }
        const data = (await resp.json()) as TvCanvasPayload;
        return { status: resp.status, data };
    },

    canvasStreamUrl: (roomSlug: string): string =>
        `/api/v1/tv/rooms/${encodeURIComponent(roomSlug)}/canvas/stream`,

    listActivity: (roomSlug?: string, limit = 40): Promise<TvSwitchActivityItem[]> => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (roomSlug) {
            params.set("room", roomSlug);
        }
        return apiFetch<TvSwitchActivityItem[]>(`/api/v1/tv/activity?${params.toString()}`);
    },

    getTrainingSummary: (roomSlug: string): Promise<TvTrainingSummary> =>
        apiFetch<TvTrainingSummary>(`/api/v1/tv/training?room=${encodeURIComponent(roomSlug)}`),

    rateSwitchEvent: (eventId: string, verdict: TvFeedbackVerdict): Promise<TvTrainingSummary> =>
        apiFetch<TvTrainingSummary>(`/api/v1/tv/events/${encodeURIComponent(eventId)}/feedback`, {
            method: "POST",
            body: JSON.stringify({ verdict }),
        }),

    resetTrainingModel: (roomSlug: string): Promise<TvTrainingSummary> =>
        apiFetch<TvTrainingSummary>("/api/v1/tv/training/reset", {
            method: "POST",
            body: JSON.stringify({ room_slug: roomSlug }),
        }),
};
