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
        <div className="grid h-full grid-cols-1 items-center gap-12 px-16 py-12 tabular-nums lg:grid-cols-12">
            <section className="flex flex-col gap-5 lg:col-span-7">
                <div
                    className="text-8xl font-light tracking-tight lg:text-9xl"
                    style={{ color: "var(--tv-ink)" }}
                >
                    {timeText}
                </div>
                <p className="text-3xl font-normal" style={{ color: "var(--tv-ink-secondary)" }}>
                    {dateText}
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-6 text-2xl">
                    {weather && (
                        <div className="flex items-center gap-3" style={{ color: "var(--tv-ink)" }}>
                            <span className="text-4xl font-semibold">{Math.round(weather.temp_f)}°</span>
                            <span style={{ color: "var(--tv-ink-secondary)" }}>{weather.condition}</span>
                            {weather.high_f !== null && weather.low_f !== null && (
                                <span className="text-xl" style={{ color: "var(--tv-ink-muted)" }}>
                                    H {Math.round(weather.high_f)}° · L {Math.round(weather.low_f)}°
                                </span>
                            )}
                        </div>
                    )}
                </div>

                <div
                    className="mt-2 flex items-center gap-3 text-xl"
                    style={{ color: "var(--tv-ink-muted)" }}
                >
                    <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: "var(--tv-accent)" }}
                        aria-hidden="true"
                    />
                    <span>{householdStatus}</span>
                    <span aria-hidden="true">·</span>
                    <span>{roomName}</span>
                </div>
            </section>

            <aside className="lg:col-span-5">
                {recentMotion ? (
                    <div className="sentinel-tv-card overflow-hidden">
                        <img
                            src={recentMotion.thumbnail_url}
                            alt={`${recentMotion.camera_name} — ${recentMotion.event_label}`}
                            className="aspect-video w-full object-cover"
                        />
                        <div className="flex items-center justify-between px-7 py-5">
                            <div>
                                <div className="text-2xl font-medium" style={{ color: "var(--tv-ink)" }}>
                                    {recentMotion.camera_name}
                                </div>
                                <div className="mt-0.5 text-lg" style={{ color: "var(--tv-ink-secondary)" }}>
                                    {recentMotion.event_label}
                                </div>
                            </div>
                            <span className="text-lg" style={{ color: "var(--tv-ink-muted)" }}>
                                {new Date(recentMotion.occurred_at).toLocaleTimeString([], {
                                    hour: "numeric",
                                    minute: "2-digit",
                                })}
                            </span>
                        </div>
                    </div>
                ) : (
                    <div className="sentinel-tv-card flex flex-col gap-2 p-9">
                        <p className="text-2xl font-medium" style={{ color: "var(--tv-ink)" }}>
                            Everything is quiet outside
                        </p>
                        <p className="text-xl" style={{ color: "var(--tv-ink-secondary)" }}>
                            No activity at the front door or driveway in the past 30 minutes.
                        </p>
                    </div>
                )}
            </aside>
        </div>
    );
}
