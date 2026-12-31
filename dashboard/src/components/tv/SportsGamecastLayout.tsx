import type { LeagueTickerItem, SportsGameView } from "../../api/tvApi";

interface SportsGamecastLayoutProps {
    game: SportsGameView | null;
    ticker: LeagueTickerItem[];
    fallbackTitle: string;
}

export function SportsGamecastLayout({ game, ticker, fallbackTitle }: SportsGamecastLayoutProps) {
    const homePct =
        game?.home_win_prob !== null && game?.home_win_prob !== undefined
            ? Math.round(Math.min(1, Math.max(0, game.home_win_prob)) * 100)
            : 50;
    const awayPct = 100 - homePct;

    return (
        <div className="flex h-full flex-col gap-6 px-10 py-8 tabular-nums">
            <header
                className="flex items-end justify-between border-b pb-5"
                style={{ borderColor: "var(--tv-border)" }}
            >
                <div className="space-y-1.5">
                    <p
                        className="font-mono text-sm font-semibold tracking-[0.2em] uppercase"
                        style={{ color: "var(--tv-copper)" }}
                    >
                        {game ? `${game.league} · LIVE GAMECAST` : "LIVE SPORTS INTERMISSION"}
                    </p>
                    <h1 className="text-5xl font-semibold tracking-tight" style={{ color: "var(--tv-ink)" }}>
                        {game ? `${game.away_team} at ${game.home_team}` : fallbackTitle}
                    </h1>
                </div>
                <div className="flex items-center gap-4">
                    {game?.broadcast && (
                        <span
                            className="rounded-lg border px-4 py-2 font-mono text-base font-medium"
                            style={{
                                borderColor: "var(--tv-border-strong)",
                                backgroundColor: "var(--tv-surface-subtle)",
                                color: "var(--tv-ink-secondary)",
                            }}
                        >
                            {game.broadcast}
                        </span>
                    )}
                    <span
                        className="rounded-lg border px-4 py-2 font-mono text-lg font-semibold"
                        style={{
                            borderColor: "var(--tv-accent-border)",
                            backgroundColor: "var(--tv-accent-soft)",
                            color: "var(--tv-accent)",
                        }}
                    >
                        {game?.status ?? "Standing By"}
                    </span>
                </div>
            </header>

            <section className="sentinel-tv-card grid grid-cols-1 items-center gap-8 p-8 lg:grid-cols-3">
                <div className="flex items-baseline justify-between lg:flex-col lg:items-start lg:gap-2">
                    <span className="font-mono text-lg uppercase" style={{ color: "var(--tv-ink-muted)" }}>
                        AWAY · {game?.away_abbr ?? "AWY"}
                    </span>
                    <span className="text-4xl font-semibold" style={{ color: "var(--tv-ink)" }}>
                        {game?.away_team ?? "Away Team"}
                    </span>
                    <span className="font-mono text-7xl font-bold" style={{ color: "var(--tv-ink)" }}>
                        {game?.away_score ?? "—"}
                    </span>
                </div>

                <div className="flex flex-col items-center gap-4 text-center">
                    <div
                        className="rounded-xl border px-6 py-3 font-mono text-3xl font-bold tracking-tight"
                        style={{
                            borderColor: "var(--tv-border-strong)",
                            backgroundColor: "var(--tv-surface-subtle)",
                            color: "var(--tv-copper)",
                        }}
                    >
                        {game?.clock ? `${game.clock} · ${game.period ?? ""}` : (game?.status ?? "LIVE")}
                    </div>

                    <div className="w-full space-y-2">
                        <div
                            className="flex justify-between font-mono text-sm"
                            style={{ color: "var(--tv-ink-secondary)" }}
                        >
                            <span>
                                {game?.away_abbr ?? "AWY"} {awayPct}%
                            </span>
                            <span>WIN PROBABILITY</span>
                            <span>
                                {homePct}% {game?.home_abbr ?? "HME"}
                            </span>
                        </div>
                        <div
                            className="flex h-3.5 w-full overflow-hidden rounded-full"
                            style={{ backgroundColor: "var(--tv-surface-subtle)" }}
                        >
                            <div
                                style={{
                                    width: `${awayPct}%`,
                                    backgroundColor: "var(--tv-copper)",
                                }}
                            />
                            <div
                                style={{
                                    width: `${homePct}%`,
                                    backgroundColor: "var(--tv-accent)",
                                }}
                            />
                        </div>
                    </div>
                </div>

                <div className="flex items-baseline justify-between lg:flex-col lg:items-end lg:gap-2">
                    <span className="font-mono text-lg uppercase" style={{ color: "var(--tv-ink-muted)" }}>
                        HOME · {game?.home_abbr ?? "HME"}
                    </span>
                    <span className="text-4xl font-semibold" style={{ color: "var(--tv-ink)" }}>
                        {game?.home_team ?? "Home Team"}
                    </span>
                    <span className="font-mono text-7xl font-bold" style={{ color: "var(--tv-accent)" }}>
                        {game?.home_score ?? "—"}
                    </span>
                </div>
            </section>

            {game?.summary && (
                <section className="sentinel-tv-card-subtle px-7 py-5">
                    <p
                        className="mb-1 font-mono text-xs font-semibold tracking-[0.2em] uppercase"
                        style={{ color: "var(--tv-copper)" }}
                    >
                        LATEST DRIVE / SCORING SUMMARY
                    </p>
                    <p className="text-2xl leading-snug" style={{ color: "var(--tv-ink)" }}>
                        {game.summary}
                    </p>
                </section>
            )}

            <section className="sentinel-tv-card flex flex-1 flex-col gap-4 p-6">
                <p
                    className="font-mono text-sm font-semibold tracking-[0.2em] uppercase"
                    style={{ color: "var(--tv-ink-muted)" }}
                >
                    AROUND THE LEAGUES
                </p>
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                    {ticker.length === 0 ? (
                        <p className="col-span-full text-xl" style={{ color: "var(--tv-ink-secondary)" }}>
                            No additional games in progress right now.
                        </p>
                    ) : (
                        ticker.slice(0, 8).map((item) => (
                            <div
                                key={`${item.league}-${item.event_id}`}
                                className="sentinel-tv-card-subtle p-4"
                            >
                                <div className="flex items-center justify-between font-mono text-xs uppercase">
                                    <span style={{ color: "var(--tv-copper)" }}>{item.league}</span>
                                    <span
                                        style={{
                                            color: item.is_live ? "var(--tv-accent)" : "var(--tv-ink-muted)",
                                        }}
                                    >
                                        {item.status}
                                    </span>
                                </div>
                                <div
                                    className="mt-2 font-mono text-2xl font-bold"
                                    style={{ color: "var(--tv-ink)" }}
                                >
                                    {item.label}
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </section>
        </div>
    );
}
