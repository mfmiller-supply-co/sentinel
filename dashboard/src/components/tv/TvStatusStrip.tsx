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
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function TvStatusStrip({ canvas, elapsedSecs, streamConnected }: TvStatusStripProps) {
    const programLabel = canvas.detected_program
        ? [canvas.detected_program.league, canvas.detected_program.title].filter(Boolean).join(" · ")
        : canvas.active_profile_name;

    const statusText = canvas.dormant_reason
        ? `BYPASS ARMED (${canvas.dormant_reason.replaceAll("_", " ").toUpperCase()})`
        : [
              canvas.audio_armed ? "HDMI 1 AUDIO ARMED" : "HDMI 1 STANDBY",
              canvas.auto_return_ready ? "AUTO-RETURN READY" : "MANUAL HOLD",
              formatDuration(elapsedSecs),
          ].join(" · ");

    return (
        <footer
            className="flex items-center justify-between gap-6 border-t px-10 py-5"
            style={{
                borderColor: "var(--tv-border)",
                backgroundColor: "var(--tv-surface)",
            }}
        >
            <div className="flex items-center gap-4">
                <span
                    className="inline-block h-3 w-3 rounded-full"
                    style={{
                        backgroundColor: canvas.dormant_reason
                            ? "var(--tv-copper)"
                            : streamConnected
                              ? "var(--tv-accent)"
                              : "var(--tv-ink-muted)",
                    }}
                    aria-hidden="true"
                />
                <span
                    className="font-mono text-lg font-semibold tracking-wider uppercase tabular-nums"
                    style={{ color: "var(--tv-ink-secondary)" }}
                >
                    {statusText}
                </span>
            </div>

            <div className="flex items-center gap-4">
                <span
                    className="rounded-full border px-4 py-1.5 text-base font-medium"
                    style={{
                        borderColor: "var(--tv-copper-border)",
                        backgroundColor: "var(--tv-copper-soft)",
                        color: "var(--tv-copper)",
                    }}
                >
                    {programLabel}
                </span>
                <span
                    className="font-mono text-sm tracking-widest uppercase"
                    style={{ color: "var(--tv-ink-muted)" }}
                >
                    {canvas.display_name}
                </span>
            </div>
        </footer>
    );
}
