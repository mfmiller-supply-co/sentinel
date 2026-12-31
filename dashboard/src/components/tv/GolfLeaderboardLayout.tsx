import type { GolfLeaderboardView } from "../../api/tvApi";

interface GolfLeaderboardLayoutProps {
    leaderboard: GolfLeaderboardView | null;
    fallbackTitle: string;
}

export function GolfLeaderboardLayout({ leaderboard, fallbackTitle }: GolfLeaderboardLayoutProps) {
    const players = leaderboard?.players ?? [];
    const featured = players.filter((p) => p.featured).slice(0, 3);

    return (
        <div className="flex h-full flex-col gap-6 px-10 py-8">
            <header
                className="flex items-end justify-between gap-6 border-b pb-5"
                style={{ borderColor: "var(--tv-border)" }}
            >
                <div className="space-y-1.5">
                    <p
                        className="font-mono text-sm font-semibold tracking-[0.2em] uppercase"
                        style={{ color: "var(--tv-copper)" }}
                    >
                        PGA TOUR · LIVE LEADERBOARD
                    </p>
                    <h1 className="text-5xl font-semibold tracking-tight" style={{ color: "var(--tv-ink)" }}>
                        {leaderboard?.tournament ?? fallbackTitle}
                    </h1>
                </div>
                <div className="flex items-center gap-4">
                    {leaderboard?.cut_line && (
                        <span
                            className="rounded-lg border px-4 py-2 font-mono text-base font-medium tabular-nums"
                            style={{
                                borderColor: "var(--tv-border-strong)",
                                backgroundColor: "var(--tv-surface-subtle)",
                                color: "var(--tv-ink-secondary)",
                            }}
                        >
                            {leaderboard.cut_line}
                        </span>
                    )}
                    <span
                        className="rounded-lg border px-4 py-2 font-mono text-base font-semibold tracking-wider uppercase"
                        style={{
                            borderColor: "var(--tv-accent-border)",
                            backgroundColor: "var(--tv-accent-soft)",
                            color: "var(--tv-accent)",
                        }}
                    >
                        {[leaderboard?.round, leaderboard?.status ?? "Live"].filter(Boolean).join(" · ")}
                    </span>
                </div>
            </header>

            <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 lg:grid-cols-12">
                <section className="sentinel-tv-card flex flex-col overflow-hidden lg:col-span-9">
                    <table className="w-full border-collapse text-left tabular-nums">
                        <thead>
                            <tr
                                className="border-b font-mono text-sm tracking-widest uppercase"
                                style={{
                                    borderColor: "var(--tv-border-strong)",
                                    color: "var(--tv-ink-muted)",
                                    backgroundColor: "var(--tv-surface-subtle)",
                                }}
                            >
                                <th className="px-6 py-4 font-semibold">POS</th>
                                <th className="px-6 py-4 font-semibold">PLAYER</th>
                                <th className="px-6 py-4 text-right font-semibold">SCORE</th>
                                <th className="px-6 py-4 text-right font-semibold">THRU</th>
                                <th className="px-6 py-4 text-right font-semibold">TODAY</th>
                            </tr>
                        </thead>
                        <tbody>
                            {players.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={5}
                                        className="px-6 py-16 text-center text-2xl"
                                        style={{ color: "var(--tv-ink-secondary)" }}
                                    >
                                        Awaiting live PGA Tour leaderboard update…
                                    </td>
                                </tr>
                            ) : (
                                players.slice(0, 15).map((row, idx) => (
                                    <tr
                                        key={`${row.position}-${row.player}`}
                                        className="border-b last:border-b-0"
                                        style={{
                                            borderColor: "var(--tv-border)",
                                            backgroundColor:
                                                idx === 0 ? "var(--tv-accent-soft)" : "transparent",
                                        }}
                                    >
                                        <td
                                            className="px-6 py-3 font-mono text-xl font-semibold"
                                            style={{ color: "var(--tv-ink-secondary)" }}
                                        >
                                            {row.position}
                                        </td>
                                        <td
                                            className="px-6 py-3 text-2xl font-medium"
                                            style={{ color: "var(--tv-ink)" }}
                                        >
                                            {row.player}
                                        </td>
                                        <td
                                            className="px-6 py-3 text-right font-mono text-2xl font-bold"
                                            style={{
                                                color: row.score.startsWith("-")
                                                    ? "var(--tv-accent)"
                                                    : "var(--tv-ink)",
                                            }}
                                        >
                                            {row.score}
                                        </td>
                                        <td
                                            className="px-6 py-3 text-right font-mono text-xl"
                                            style={{ color: "var(--tv-ink-secondary)" }}
                                        >
                                            {row.thru}
                                        </td>
                                        <td
                                            className="px-6 py-3 text-right font-mono text-xl"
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

                <aside className="flex flex-col gap-5 lg:col-span-3">
                    <div className="sentinel-tv-card flex flex-1 flex-col gap-4 p-6">
                        <p
                            className="font-mono text-sm font-semibold tracking-[0.18em] uppercase"
                            style={{ color: "var(--tv-copper)" }}
                        >
                            FEATURED LEADERS
                        </p>
                        <div className="space-y-4">
                            {featured.length === 0 ? (
                                <p className="text-lg" style={{ color: "var(--tv-ink-muted)" }}>
                                    Featured pairings appear when the round is underway.
                                </p>
                            ) : (
                                featured.map((p) => (
                                    <div
                                        key={p.player}
                                        className="sentinel-tv-card-subtle flex items-center justify-between px-5 py-4"
                                    >
                                        <div>
                                            <div
                                                className="font-mono text-sm"
                                                style={{ color: "var(--tv-ink-muted)" }}
                                            >
                                                POS {p.position} · THRU {p.thru}
                                            </div>
                                            <div
                                                className="text-2xl font-semibold"
                                                style={{ color: "var(--tv-ink)" }}
                                            >
                                                {p.player}
                                            </div>
                                        </div>
                                        <div
                                            className="font-mono text-3xl font-bold"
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
