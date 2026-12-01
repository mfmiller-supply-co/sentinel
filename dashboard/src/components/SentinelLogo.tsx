import { useId } from "react";

/**
 * Bespoke architectural Sentinel brand mark — chamfered hexagonal crest,
 * interlocking geometric aperture chevrons, and optic beacon diamond.
 * Automatically adapts to every Sentinel theme via CSS custom properties.
 */
export function SentinelLogo({
    size = 36,
    animated = false,
    variant = "mark",
    className = "",
}: {
    size?: number;
    animated?: boolean;
    variant?: "mark" | "lockup";
    className?: string;
}) {
    const uid = useId();
    const gradId = `sentinel-grad-${uid}`;

    const mark = (
        <svg
            width={size}
            height={size}
            viewBox="0 0 128 128"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
        >
            <defs>
                <linearGradient id={gradId} x1="20" y1="12" x2="108" y2="116" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="var(--status-warn, #fabd2f)" />
                    <stop offset="55%" stopColor="var(--accent, #fe8019)" />
                    <stop offset="100%" stopColor="var(--accent-hover, #d65d0e)" />
                </linearGradient>
            </defs>

            {animated && (
                <circle
                    cx="64"
                    cy="64"
                    r="58"
                    stroke={`url(#${gradId})`}
                    strokeWidth="2.5"
                    strokeDasharray="64 28 14 28"
                    strokeLinecap="round"
                    opacity="0.65"
                    className="sentinel-orbit origin-center"
                />
            )}

            {/* Outer Chamfered Shield Crest */}
            <path
                d="M64 14L104 30.5V65.5C104 89.5 87 106 64 113.5C41 106 24 89.5 24 65.5V30.5L64 14Z"
                fill="var(--bg-elevated, #282828)"
                stroke={`url(#${gradId})`}
                strokeWidth="5.5"
                strokeLinejoin="round"
            />

            {/* Architectural Inner Frame */}
            <path
                d="M64 24L94.5 36.5V64.5C94.5 83.2 81.2 96 64 102.5C46.8 96 33.5 83.2 33.5 64.5V36.5L64 24Z"
                stroke="var(--text-primary, #ebdbb2)"
                strokeOpacity="0.16"
                strokeWidth="1.75"
                strokeLinejoin="round"
            />

            {/* Interlocking Geometric S-Aperture Chevrons */}
            <path
                d="M45 52L64 39.5L83 52"
                stroke="var(--text-primary, #ebdbb2)"
                strokeWidth="5.5"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            <path
                d="M83 74L64 86.5L45 74"
                stroke="var(--text-secondary, #d5c4a1)"
                strokeOpacity="0.72"
                strokeWidth="5.5"
                strokeLinecap="round"
                strokeLinejoin="round"
            />

            {/* Central Watchtower Optic Diamond */}
            <path
                d="M64 51L75.5 63L64 75L52.5 63L64 51Z"
                fill={`url(#${gradId})`}
                className={animated ? "sentinel-beacon origin-center" : undefined}
            />
            <circle cx="64" cy="63" r="3.4" fill="var(--bg-canvas, #1d2021)" />
        </svg>
    );

    if (variant === "lockup") {
        return (
            <span className={`inline-flex items-center gap-3 ${className}`}>
                {mark}
                <span className="flex flex-col leading-none">
                    <span className="text-[17px] font-semibold tracking-tight text-[var(--text-primary)]">
                        Sentinel
                    </span>
                    <span className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-muted)]">
                        Control Plane
                    </span>
                </span>
            </span>
        );
    }

    return <span className={`inline-flex shrink-0 items-center justify-center ${className}`}>{mark}</span>;
}
