import { useEffect, useState } from "react";
import type { TvCameraMotionCard, TvCanvasWeatherSummary } from "../../api/tvApi";

interface CalmAmbientHouseLayoutProps {
    weather: TvCanvasWeatherSummary | null;
    recentMotion: TvCameraMotionCard | null;
    householdStatus: string;
    roomName: string;
}

export function CalmAmbientHouseLayout({
    weather,
    recentMotion,
    householdStatus,
    roomName,
}: CalmAmbientHouseLayoutProps) {
    const [now, setNow] = useState(() => new Date());

    useEffect(() => {
        const id = window.setInterval(() => setNow(new Date()), 1000);
        return () => window.clearInterval(id);
    }, []);

    const timeText = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const dateText = now.toLocaleDateString([], {
        weekday: "long",
        month: "long",
        day: "numeric",
    });

    return (
        <div className="grid h-full grid-cols-1 items-center gap-10 px-14 py-12 tabular-nums lg:grid-cols-12">
            <section className="flex flex-col gap-6 lg:col-span-7">
                <span
                    className="w-fit rounded-full border px-4 py-1.5 font-mono text-sm font-semibold tracking-[0.18em] uppercase"
                    style={{
                        borderColor: "var(--tv-accent-border)",
                        backgroundColor: "var(--tv-accent-soft)",
                        color: "var(--tv-accent)",
                    }}
                >
                    {householdStatus}
                </span>

                <div
                    className="font-mono text-8xl font-semibold tracking-tight lg:text-9xl"
                    style={{ color: "var(--tv-ink)" }}
                >
                    {timeText}
                </div>
                <p className="text-3xl font-normal" style={{ color: "var(--tv-ink-secondary)" }}>
                    {dateText} · {roomName}
                </p>

                {weather && (
                    <div className="sentinel-tv-card mt-4 flex items-center justify-between px-8 py-6">
                        <div>
                            <p
                                className="font-mono text-sm tracking-[0.18em] uppercase"
                                style={{ color: "var(--tv-copper)" }}
                            >
                                {weather.location_label ?? "LOCAL WEATHER"}
                            </p>
                            <p className="mt-1 text-3xl font-medium" style={{ color: "var(--tv-ink)" }}>
                                {weather.condition}
                            </p>
                        </div>
                        <div className="text-right">
                            <div className="font-mono text-6xl font-bold" style={{ color: "var(--tv-ink)" }}>
                                {Math.round(weather.temp_f)}°
                            </div>
                            {weather.high_f !== null && weather.low_f !== null && (
                                <div
                                    className="font-mono text-lg"
                                    style={{ color: "var(--tv-ink-secondary)" }}
                                >
                                    H {Math.round(weather.high_f)}° · L {Math.round(weather.low_f)}°
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </section>

            <aside className="lg:col-span-5">
                {recentMotion ? (
                    <div className="sentinel-tv-card overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4">
                            <span
                                className="font-mono text-sm font-semibold tracking-[0.18em] uppercase"
                                style={{ color: "var(--tv-copper)" }}
                            >
                                {recentMotion.camera_name}
                            </span>
                            <span className="font-mono text-sm" style={{ color: "var(--tv-ink-muted)" }}>
                                {new Date(recentMotion.occurred_at).toLocaleTimeString([], {
                                    hour: "numeric",
                                    minute: "2-digit",
                                })}
                            </span>
                        </div>
                        <img
                            src={recentMotion.thumbnail_url}
                            alt={`${recentMotion.camera_name} — ${recentMotion.event_label}`}
                            className="aspect-video w-full object-cover"
                        />
                        <div className="px-6 py-4 text-xl font-medium" style={{ color: "var(--tv-ink)" }}>
                            {recentMotion.event_label}
                        </div>
                    </div>
                ) : (
                    <div className="sentinel-tv-card flex flex-col gap-3 p-8">
                        <p
                            className="font-mono text-sm font-semibold tracking-[0.18em] uppercase"
                            style={{ color: "var(--tv-copper)" }}
                        >
                            ENTRYWAY CAMERAS
                        </p>
                        <p className="text-2xl font-medium" style={{ color: "var(--tv-ink)" }}>
                            Quiet across Front Door &amp; Driveway
                        </p>
                        <p className="text-lg" style={{ color: "var(--tv-ink-secondary)" }}>
                            No exterior motion recorded in the last 30 minutes.
                        </p>
                    </div>
                )}
            </aside>
        </div>
    );
}
