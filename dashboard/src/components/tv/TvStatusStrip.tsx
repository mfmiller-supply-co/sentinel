import type { TvCanvasPayload } from "../../api/tvApi";

interface TvStatusStripProps {
    canvas: TvCanvasPayload;
    elapsedSecs: number;
    streamConnected: boolean;
}

function formatDuration(totalSecs: number): string {
    const safe = Math.max(0, Math.floor(totalSecs));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function TvStatusStrip({ canvas, elapsedSecs, streamConnected }: TvStatusStripProps) {
    const programLabel = canvas.detected_program?.title ?? canvas.active_profile_name;

    const statusText = canvas.dormant_reason
        ? "Auto-return paused"
        : canvas.auto_return_ready
          ? `Returning automatically when your show resumes · ${formatDuration(elapsedSecs)}`
          : `Commercial break · ${formatDuration(elapsedSecs)}`;

    return (
        <footer className="flex items-center justify-between gap-6 px-14 py-6">
            <div className="flex items-center gap-3">
                <span
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{
                        backgroundColor: canvas.dormant_reason
                            ? "var(--tv-warm)"
                            : streamConnected
                              ? "var(--tv-accent)"
                              : "var(--tv-ink-muted)",
                    }}
                    aria-hidden="true"
                />
                <span
                    className="text-lg font-normal tabular-nums"
                    style={{ color: "var(--tv-ink-secondary)" }}
                >
                    {statusText}
                </span>
            </div>

            <div className="flex items-center gap-3 text-lg" style={{ color: "var(--tv-ink-muted)" }}>
                <span className="font-medium" style={{ color: "var(--tv-ink-secondary)" }}>
                    {programLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span>{canvas.display_name}</span>
            </div>
        </footer>
    );
}
