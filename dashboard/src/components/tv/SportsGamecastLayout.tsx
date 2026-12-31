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
        <div className="flex h-full flex-col justify-between gap-8 px-14 pt-12 pb-4 tabular-nums">
            <header className="flex items-baseline justify-between gap-6">
                <div>
                    <h1 className="text-5xl font-semibold tracking-tight" style={{ color: "var(--tv-ink)" }}>
                        {game ? `${game.away_team} at ${game.home_team}` : fallbackTitle}
                    </h1>
                    <p className="mt-2 text-2xl" style={{ color: "var(--tv-ink-secondary)" }}>
                        {[game?.league, game?.broadcast].filter(Boolean).join("  ·  ") || "Live Game"}
                    </p>
                </div>
                <span
                    className="rounded-full px-6 py-2.5 text-2xl font-semibold"
                    style={{
                        backgroundColor: "var(--tv-accent-soft)",
                        color: "var(--tv-accent)",
                    }}
                >
                    {game?.status ?? "Live"}
                </span>
            </header>

            <section className="sentinel-tv-card flex flex-col gap-8 p-10">
                <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-3">
                    <div className="flex items-baseline justify-between lg:flex-col lg:items-start lg:gap-1">
                        <span className="text-2xl font-medium" style={{ color: "var(--tv-ink-secondary)" }}>
                            {game?.away_team ?? "Away"}
                        </span>
                        <span
                            className="text-8xl font-semibold tracking-tight"
                            style={{ color: "var(--tv-ink)" }}
                        >
                            {game?.away_score ?? "—"}
                        </span>
                    </div>

                    <div className="flex flex-col items-center gap-5 text-center">
                        <div className="text-3xl font-medium" style={{ color: "var(--tv-ink-secondary)" }}>
                            {game?.clock
                                ? `${game.period ?? ""}  ·  ${game.clock}`
                                : (game?.status ?? "In Progress")}
                        </div>

                        <div className="w-full space-y-2.5">
                            <div
                                className="flex justify-between text-lg"
                                style={{ color: "var(--tv-ink-secondary)" }}
                            >
                                <span>
                                    {game?.away_abbr ?? "AWY"} {awayPct}%
                                </span>
                                <span style={{ color: "var(--tv-ink-muted)" }}>Win probability</span>
                                <span>
                                    {game?.home_abbr ?? "HME"} {homePct}%
                                </span>
                            </div>
                            <div
                                className="flex h-2.5 w-full overflow-hidden rounded-full"
                                style={{ backgroundColor: "var(--tv-surface-subtle)" }}
                            >
                                <div
                                    style={{
                                        width: `${awayPct}%`,
                                        backgroundColor: "var(--tv-accent-secondary)",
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

                    <div className="flex items-baseline justify-between lg:flex-col lg:items-end lg:gap-1">
                        <span className="text-2xl font-medium" style={{ color: "var(--tv-ink-secondary)" }}>
                            {game?.home_team ?? "Home"}
                        </span>
                        <span
                            className="text-8xl font-semibold tracking-tight"
                            style={{ color: "var(--tv-ink)" }}
                        >
                            {game?.home_score ?? "—"}
                        </span>
                    </div>
                </div>

                {game?.summary && (
                    <div
                        className="border-t pt-6 text-2xl font-normal leading-relaxed"
                        style={{ borderColor: "var(--tv-border)", color: "var(--tv-ink-secondary)" }}
                    >
                        {game.summary}
                    </div>
                )}
            </section>

            <section className="space-y-4">
                <h2 className="text-xl font-medium" style={{ color: "var(--tv-ink-muted)" }}>
                    Other Games
                </h2>
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                    {ticker.length === 0 ? (
                        <p className="col-span-full text-xl" style={{ color: "var(--tv-ink-muted)" }}>
                            No other games live right now.
                        </p>
                    ) : (
                        ticker.slice(0, 4).map((item) => (
                            <div
                                key={`${item.league}-${item.event_id}`}
                                className="sentinel-tv-card-subtle px-6 py-5"
                            >
                                <div className="flex items-center justify-between text-base">
                                    <span style={{ color: "var(--tv-ink-muted)" }}>{item.league}</span>
                                    <span
                                        style={{
                                            color: item.is_live ? "var(--tv-accent)" : "var(--tv-ink-muted)",
                                        }}
                                    >
                                        {item.status}
                                    </span>
                                </div>
                                <div
                                    className="mt-2 text-2xl font-semibold"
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
