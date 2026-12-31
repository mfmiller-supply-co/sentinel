import type { GolfLeaderboardView } from "../../api/tvApi";

interface GolfLeaderboardLayoutProps {
    leaderboard: GolfLeaderboardView | null;
    fallbackTitle: string;
}

export function GolfLeaderboardLayout({ leaderboard, fallbackTitle }: GolfLeaderboardLayoutProps) {
    const players = leaderboard?.players ?? [];
    const featured = players.filter((p) => p.featured).slice(0, 3);
    const metaParts = [leaderboard?.round, leaderboard?.status ?? "Live", leaderboard?.cut_line].filter(
        Boolean,
    );

    return (
        <div className="flex h-full flex-col gap-8 px-14 pt-12 pb-4">
            <header className="flex items-baseline justify-between gap-6">
                <div>
                    <h1 className="text-5xl font-semibold tracking-tight" style={{ color: "var(--tv-ink)" }}>
                        {leaderboard?.tournament ?? fallbackTitle}
                    </h1>
                    <p className="mt-2 text-2xl font-normal" style={{ color: "var(--tv-ink-secondary)" }}>
                        {metaParts.join("  ·  ")}
                    </p>
                </div>
                <span
                    className="inline-flex items-center gap-2.5 rounded-full px-5 py-2 text-lg font-medium"
                    style={{
                        backgroundColor: "var(--tv-accent-soft)",
                        color: "var(--tv-accent)",
                    }}
                >
                    <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: "var(--tv-accent)" }}
                    />
                    Live
                </span>
            </header>

            <div className="grid min-h-0 flex-1 grid-cols-1 gap-8 lg:grid-cols-12">
                <section className="sentinel-tv-card flex flex-col overflow-hidden p-3 lg:col-span-8">
                    <table className="w-full border-collapse text-left tabular-nums">
                        <thead>
                            <tr className="text-base font-medium" style={{ color: "var(--tv-ink-muted)" }}>
                                <th className="px-6 py-4 font-medium">Pos</th>
                                <th className="px-6 py-4 font-medium">Player</th>
                                <th className="px-6 py-4 text-right font-medium">Total</th>
                                <th className="px-6 py-4 text-right font-medium">Thru</th>
                                <th className="px-6 py-4 text-right font-medium">Today</th>
                            </tr>
                        </thead>
                        <tbody>
                            {players.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={5}
                                        className="px-6 py-20 text-center text-2xl"
                                        style={{ color: "var(--tv-ink-secondary)" }}
                                    >
                                        Updating leaderboard…
                                    </td>
                                </tr>
                            ) : (
                                players.slice(0, 12).map((row, idx) => (
                                    <tr
                                        key={`${row.position}-${row.player}`}
                                        style={{
                                            backgroundColor:
                                                idx === 0
                                                    ? "var(--tv-accent-soft)"
                                                    : idx % 2 === 1
                                                      ? "var(--tv-row-highlight)"
                                                      : "transparent",
                                        }}
                                    >
                                        <td
                                            className="rounded-l-xl px-6 py-3.5 text-xl font-medium"
                                            style={{ color: "var(--tv-ink-secondary)" }}
                                        >
                                            {row.position}
                                        </td>
                                        <td
                                            className="px-6 py-3.5 text-2xl font-medium"
                                            style={{ color: "var(--tv-ink)" }}
                                        >
                                            {row.player}
                                        </td>
                                        <td
                                            className="px-6 py-3.5 text-right text-2xl font-semibold"
                                            style={{
                                                color: row.score.startsWith("-")
                                                    ? "var(--tv-accent)"
                                                    : "var(--tv-ink)",
                                            }}
                                        >
                                            {row.score}
                                        </td>
                                        <td
                                            className="px-6 py-3.5 text-right text-xl"
                                            style={{ color: "var(--tv-ink-secondary)" }}
                                        >
                                            {row.thru}
                                        </td>
                                        <td
                                            className="rounded-r-xl px-6 py-3.5 text-right text-xl"
                                            style={{ color: "var(--tv-ink-secondary)" }}
                                        >
                                            {row.today}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </section>

                <aside className="flex flex-col gap-5 lg:col-span-4">
                    <div className="sentinel-tv-card flex flex-1 flex-col gap-5 p-7">
                        <h2 className="text-xl font-medium" style={{ color: "var(--tv-ink-secondary)" }}>
                            Top of the Board
                        </h2>
                        <div className="space-y-4">
                            {featured.length === 0 ? (
                                <p className="text-xl" style={{ color: "var(--tv-ink-muted)" }}>
                                    Leaders will appear once the round begins.
                                </p>
                            ) : (
                                featured.map((p) => (
                                    <div
                                        key={p.player}
                                        className="sentinel-tv-card-subtle flex items-center justify-between px-6 py-5"
                                    >
                                        <div>
                                            <div
                                                className="text-2xl font-semibold"
                                                style={{ color: "var(--tv-ink)" }}
                                            >
                                                {p.player}
                                            </div>
                                            <div
                                                className="mt-1 text-lg"
                                                style={{ color: "var(--tv-ink-muted)" }}
                                            >
                                                {p.position} · Thru {p.thru} · Today {p.today}
                                            </div>
                                        </div>
                                        <div
                                            className="text-4xl font-semibold"
                                            style={{ color: "var(--tv-accent)" }}
                                        >
                                            {p.score}
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </aside>
            </div>
        </div>
    );
}
