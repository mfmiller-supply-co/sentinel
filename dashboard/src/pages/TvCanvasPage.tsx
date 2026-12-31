import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { tvApi, type TvCanvasPayload } from "../api/tvApi";
import { CalmAmbientHouseLayout } from "../components/tv/CalmAmbientHouseLayout";
import { GolfLeaderboardLayout } from "../components/tv/GolfLeaderboardLayout";
import { SportsGamecastLayout } from "../components/tv/SportsGamecastLayout";
import { TvAmbientBackdrop, type TvAmbientMood } from "../components/tv/TvAmbientBackdrop";
import { TvStatusStrip } from "../components/tv/TvStatusStrip";
import { Button } from "../components/ui";

interface TvCanvasPageProps {
    roomSlug: string;
}

/**
 * 10-Foot 4K60 Broadcast Studio Kiosk Route (`/tv/:room`).
 * - Zero login required on LAN/Tailscale; Passkey-gated externally via Cloudflare Tunnel.
 * - Continuously pre-warmed via SSE (`/api/v1/tv/rooms/:slug/canvas/stream`) so HDMI 2 flips
 *   active with zero loading flash.
 */
export function TvCanvasPage({ roomSlug }: TvCanvasPageProps) {
    const [canvas, setCanvas] = useState<TvCanvasPayload | null>(null);
    const [unauthorized, setUnauthorized] = useState(false);
    const [streamConnected, setStreamConnected] = useState(false);
    const [elapsedSecs, setElapsedSecs] = useState(0);

    useEffect(() => {
        let cancelled = false;
        let source: EventSource | null = null;

        void tvApi.getCanvas(roomSlug).then((res) => {
            if (cancelled) return;
            if (res.status === 401 || res.status === 403) {
                setUnauthorized(true);
                return;
            }
            if (res.data) {
                setCanvas(res.data);
                setElapsedSecs(res.data.commercial_elapsed_secs);
            }

            // Open persistent SSE stream to stay continuously pre-warmed while HDMI 2 is idle.
            if (typeof EventSource !== "undefined") {
                source = new EventSource(tvApi.canvasStreamUrl(roomSlug), {
                    withCredentials: true,
                });
                source.onopen = () => {
                    if (!cancelled) setStreamConnected(true);
                };
                source.addEventListener("canvas", (ev: MessageEvent<string>) => {
                    if (cancelled) return;
                    try {
                        const next = JSON.parse(ev.data) as TvCanvasPayload;
                        setCanvas(next);
                        setElapsedSecs(next.commercial_elapsed_secs);
                        setStreamConnected(true);
                    } catch {
                        // ignore malformed frame
                    }
                });
                source.onerror = () => {
                    if (!cancelled) setStreamConnected(false);
                };
            }
        });

        return () => {
            cancelled = true;
            source?.close();
        };
    }, [roomSlug]);

    // Smooth 1-second local commercial break timer between SSE frames.
    useEffect(() => {
        if (!canvas || canvas.active_state !== "commercial_active") {
            return;
        }
        const id = window.setInterval(() => {
            setElapsedSecs((prev) => Math.min(prev + 1, canvas.max_commercial_secs));
        }, 1000);
        return () => window.clearInterval(id);
    }, [canvas]);

    if (unauthorized) {
        return (
            <div className="sentinel-tv-studio flex h-full w-full items-center justify-center p-10">
                <div className="sentinel-tv-card max-w-lg space-y-5 p-8 text-center">
                    <span
                        className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl"
                        style={{ backgroundColor: "var(--tv-accent-soft)", color: "var(--tv-accent)" }}
                    >
                        <Lock className="h-6 w-6" />
                    </span>
                    <h1 className="text-2xl font-semibold" style={{ color: "var(--tv-ink)" }}>
                        Sign in required outside Home Wi-Fi
                    </h1>
                    <p className="text-base leading-relaxed" style={{ color: "var(--tv-ink-secondary)" }}>
                        Sentinel TV intermission canvases open automatically on LAN and Tailscale. Sign in
                        with your Sentinel Passkey to preview remotely.
                    </p>
                    <Button variant="primary" onClick={() => window.location.assign("/")}>
                        Sign In to Sentinel
                    </Button>
                </div>
            </div>
        );
    }

    const activeCanvas: TvCanvasPayload = canvas ?? {
        room_slug: roomSlug,
        display_name: roomSlug.replaceAll("-", " "),
        node_connected: false,
        active_state: "program_active",
        audio_armed: true,
        auto_return_ready: true,
        commercial_elapsed_secs: 0,
        max_commercial_secs: 270,
        layout: "calm_ambient_house",
        action_mode: "smart_swap",
        active_profile_name: "Calm Ambient House",
        detected_program: null,
        dormant_reason: null,
        snoozed_until: null,
        golf_leaderboard: null,
        active_game: null,
        league_ticker: [],
        weather: null,
        recent_camera_motion: null,
        household_status_label: "All Systems Quiet",
        updated_at: "",
    };

    const fallbackTitle = activeCanvas.detected_program?.title ?? activeCanvas.active_profile_name;
    const mood: TvAmbientMood =
        activeCanvas.layout === "golf_leaderboard"
            ? "golf"
            : activeCanvas.layout === "sports_gamecast" ||
                activeCanvas.layout === "multi_league_ticker" ||
                activeCanvas.layout === "highlights_and_stats"
              ? "sports"
              : "ambient";

    return (
        <div
            data-tv-mood={mood}
            className="sentinel-tv-studio relative flex h-full w-full flex-col overflow-hidden"
        >
            <TvAmbientBackdrop mood={mood} />

            <main className="relative z-10 min-h-0 flex-1 overflow-hidden">
                {activeCanvas.layout === "golf_leaderboard" ? (
                    <GolfLeaderboardLayout
                        leaderboard={activeCanvas.golf_leaderboard}
                        fallbackTitle={fallbackTitle}
                    />
                ) : activeCanvas.layout === "sports_gamecast" ||
                  activeCanvas.layout === "multi_league_ticker" ||
                  activeCanvas.layout === "highlights_and_stats" ? (
                    <SportsGamecastLayout
                        game={activeCanvas.active_game}
                        ticker={activeCanvas.league_ticker}
                        fallbackTitle={fallbackTitle}
                    />
                ) : (
                    <CalmAmbientHouseLayout
                        weather={activeCanvas.weather}
                        recentMotion={activeCanvas.recent_camera_motion}
                        householdStatus={activeCanvas.household_status_label}
                        roomName={activeCanvas.display_name}
                    />
                )}
            </main>

            <div className="relative z-10">
                <TvStatusStrip
                    canvas={activeCanvas}
                    elapsedSecs={elapsedSecs}
                    streamConnected={streamConnected}
                />
            </div>
        </div>
    );
}
