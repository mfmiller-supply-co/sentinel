import {
    useRef,
    type CSSProperties,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    type SVGProps,
} from "react";
import { getScrollOffsetSum, wasRecentlyScrolling } from "../lib/touchScrollGuard";
import { useMobilePrefs } from "../pwa/mobilePreferences";
import { hapticTap, isLikelyIosTouchDevice, type HapticStyle } from "../pwa/nativeCapabilities";

export function StatusDot({ tone = "ok" }: { tone?: "ok" | "warn" | "err" | "muted" }) {
    const color =
        tone === "ok"
            ? "bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]"
            : tone === "warn"
              ? "bg-[var(--status-warn)]"
              : tone === "err"
                ? "bg-[var(--status-err)]"
                : "bg-[var(--text-muted)]";
    return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${color}`} aria-hidden="true" />;
}

/**
 * Tactile native-haptic button for primary mobile actions (bottom dock tabs, key tiles, FABs):
 * - On iOS touch devices (with haptics enabled), renders as a `<label>` containing an invisible
 *   native `<input type="checkbox" switch>` so physical user taps natively fire WebKit's UISwitch haptic
 *   (working even on iOS 26.2+ where programmatic `label.click()` is restricted).
 * - On Android / desktop, renders a standard `<button>` with `navigator.vibrate()`.
 */
export function HapticTapButton({
    onClick,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    disabled = false,
    className = "",
    style,
    ariaLabel,
    ariaCurrent,
    ariaExpanded,
    ariaHaspopup,
    dataTestId,
    title,
    hapticStyle = "light",
    scrollSafe = false,
    children,
}: {
    onClick: () => void;
    onPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove?: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp?: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel?: (e: ReactPointerEvent<HTMLElement>) => void;
    disabled?: boolean;
    className?: string;
    style?: CSSProperties;
    ariaLabel?: string;
    ariaCurrent?: "page" | undefined;
    ariaExpanded?: boolean;
    ariaHaspopup?: "dialog" | "menu" | "listbox" | "tree" | "grid" | boolean;
    dataTestId?: string;
    title?: string;
    hapticStyle?: HapticStyle;
    /** Guards against firing taps while scrolling inside vertical lists on iOS. */
    scrollSafe?: boolean;
    children: ReactNode;
}) {
    const mobilePrefs = useMobilePrefs();
    const useNativeIosSwitch = mobilePrefs.hapticsEnabled && isLikelyIosTouchDevice() && !disabled;
    const touchRef = useRef<{
        startX: number;
        startY: number;
        startScroll: number;
        startedAfterScroll: boolean;
        moved: boolean;
    } | null>(null);

    if (useNativeIosSwitch) {
        return (
            <label
                role="button"
                tabIndex={0}
                aria-label={ariaLabel}
                aria-current={ariaCurrent}
                aria-expanded={ariaExpanded}
                aria-haspopup={ariaHaspopup}
                data-testid={dataTestId}
                title={title}
                style={scrollSafe ? { touchAction: "pan-y", ...style } : style}
                onPointerDown={(e) => {
                    if (scrollSafe) {
                        touchRef.current = {
                            startX: e.clientX,
                            startY: e.clientY,
                            startScroll: getScrollOffsetSum(e.currentTarget),
                            startedAfterScroll: wasRecentlyScrolling(180),
                            moved: false,
                        };
                    }
                    onPointerDown?.(e);
                }}
                onPointerMove={(e) => {
                    if (scrollSafe && touchRef.current) {
                        const dx = Math.abs(e.clientX - touchRef.current.startX);
                        const dy = Math.abs(e.clientY - touchRef.current.startY);
                        if (dx > 8 || dy > 8) {
                            touchRef.current.moved = true;
                        }
                    }
                    onPointerMove?.(e);
                }}
                onPointerUp={onPointerUp}
                onPointerCancel={(e) => {
                    touchRef.current = null;
                    onPointerCancel?.(e);
                }}
                onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onClick();
                    }
                }}
                className={`relative select-none ${className}`}
            >
                <input
                    type="checkbox"
                    aria-hidden="true"
                    tabIndex={-1}
                    ref={(el) => {
                        if (el) el.setAttribute("switch", "");
                    }}
                    onChange={(e) => {
                        if (scrollSafe) {
                            const t = touchRef.current;
                            touchRef.current = null;
                            if (t) {
                                const scrollDelta = Math.abs(
                                    getScrollOffsetSum(e.currentTarget) - t.startScroll,
                                );
                                if (t.startedAfterScroll || t.moved || scrollDelta >= 2) {
                                    return;
                                }
                            } else if (wasRecentlyScrolling(160)) {
                                return;
                            }
                        }
                        onClick();
                    }}
                    style={{
                        position: "absolute",
                        inset: 0,
                        width: "100%",
                        height: "100%",
                        margin: 0,
                        padding: 0,
                        opacity: 0.001,
                        appearance: "auto",
                        cursor: "pointer",
                        touchAction: scrollSafe ? "pan-y" : undefined,
                        WebkitTapHighlightColor: "transparent",
                        zIndex: 1,
                    }}
                />
                {children}
            </label>
        );
    }

    return (
        <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            aria-current={ariaCurrent}
            aria-expanded={ariaExpanded}
            aria-haspopup={ariaHaspopup}
            data-testid={dataTestId}
            title={title}
            style={style}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onClick={() => {
                hapticTap(hapticStyle);
                onClick();
            }}
            className={className}
        >
            {children}
        </button>
    );
}

/* ============================================================================
   OPTICAL KEYBOARD & KEYCAP GLYPHS (pixel-aligned 16x16 vector glyphs)
   Replaces inconsistent/tiny system fallback unicode glyphs (⌘ ⇧ ⌥ ⌃ ↵ ↑ ↓ ← →)
   ============================================================================ */

export type KeycapGlyphProps = SVGProps<SVGSVGElement>;

export function CmdGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.55}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M5.75 5.75V4.25a1.75 1.75 0 1 0-1.75 1.75h8a1.75 1.75 0 1 0-1.75-1.75v7.5a1.75 1.75 0 1 0 1.75-1.75H4a1.75 1.75 0 1 0 1.75 1.75v-6Z" />
        </svg>
    );
}

export function ShiftGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.55}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M8 2.5 2.75 8.5h3v4.75h4.5V8.5h3L8 2.5Z" />
        </svg>
    );
}

export function OptionGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.55}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M2.25 4.25h3.25l4.75 7.5h3.5" />
            <path d="M9.75 4.25h4" />
        </svg>
    );
}

export function CtrlGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M3.5 10.25 8 5.25l4.5 5" />
        </svg>
    );
}

export function ReturnGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.55}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M12.75 3.75v4.5a1.5 1.5 0 0 1-1.5 1.5H3.5" />
            <path d="M6.25 7 3.5 9.75 6.25 12.5" />
        </svg>
    );
}

export function ArrowUpGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M8 12.75V3.5" />
            <path d="M4.5 6.75 8 3.25l3.5 3.5" />
        </svg>
    );
}

export function ArrowDownGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M8 3.25v9.25" />
            <path d="M4.5 9.25 8 12.75l3.5-3.5" />
        </svg>
    );
}

export function ArrowLeftGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M12.75 8H3.5" />
            <path d="M6.75 4.5 3.25 8l3.5 3.5" />
        </svg>
    );
}

export function ArrowRightGlyph({ className, ...props }: KeycapGlyphProps) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...props}
        >
            <path d="M3.25 8h9.25" />
            <path d="M9.25 4.5 12.75 8l-3.5 3.5" />
        </svg>
    );
}

const GLYPH_TOKENS = new Set(["⌘", "⇧", "⌥", "⌃", "↵", "↑", "↓", "←", "→"]);

function tokenizeShortcut(raw: string): string[] {
    const trimmed = raw.trim();
    if (!trimmed) {
        return [];
    }

    const parts: string[] = [];
    for (const chunk of trimmed.split(/\s+/)) {
        if (!chunk) {
            continue;
        }
        const subChunks = chunk === "+" ? ["+"] : chunk.split("+").filter(Boolean);
        for (const sub of subChunks) {
            let buffer = "";
            for (const ch of Array.from(sub)) {
                if (GLYPH_TOKENS.has(ch)) {
                    if (buffer) {
                        parts.push(buffer);
                        buffer = "";
                    }
                    parts.push(ch);
                } else {
                    buffer += ch;
                }
            }
            if (buffer) {
                parts.push(buffer);
            }
        }
    }
    return parts;
}

function renderKeyToken(token: string, iconSizeClass: string): ReactNode {
    switch (token) {
        case "⌘":
            return <CmdGlyph className={iconSizeClass} />;
        case "⇧":
            return <ShiftGlyph className={iconSizeClass} />;
        case "⌥":
            return <OptionGlyph className={iconSizeClass} />;
        case "⌃":
            return <CtrlGlyph className={iconSizeClass} />;
        case "↵":
            return <ReturnGlyph className={iconSizeClass} />;
        case "↑":
            return <ArrowUpGlyph className={iconSizeClass} />;
        case "↓":
            return <ArrowDownGlyph className={iconSizeClass} />;
        case "←":
            return <ArrowLeftGlyph className={iconSizeClass} />;
        case "→":
            return <ArrowRightGlyph className={iconSizeClass} />;
        default:
            return token;
    }
}

function hasBaseDisplayOverride(className: string): boolean {
    return className
        .split(/\s+/)
        .some(
            (tok) =>
                tok === "hidden" ||
                tok === "block" ||
                tok === "inline" ||
                tok === "flex" ||
                tok === "inline-block" ||
                tok === "grid",
        );
}

const KBD_CAP_SIZES: Record<"xs" | "sm" | "md", string> = {
    xs: "h-[18px] min-w-[18px] px-1 text-[10px]",
    sm: "h-[20px] min-w-[20px] px-1.5 text-[11px]",
    md: "h-[22px] min-w-[22px] px-1.5 text-[12px]",
};

const KBD_GLYPH_SIZES: Record<"xs" | "sm" | "md", string> = {
    xs: "h-[10px] w-[10px]",
    sm: "h-[11px] w-[11px]",
    md: "h-[12px] w-[12px]",
};

function kbdCapClass(size: "xs" | "sm" | "md", active: boolean): string {
    const tone = active
        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-[0_1.5px_0_var(--accent-hover)]"
        : "border-[var(--border-strong)]/90 bg-gradient-to-b from-[var(--bg-subtle)] to-[var(--bg-surface)] text-[var(--text-secondary)] shadow-[0_1.5px_0_var(--border-strong),inset_0_1px_0_rgba(255,255,255,0.12)]";
    return `inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-[5px] border font-mono font-medium leading-none tracking-normal ${tone} ${KBD_CAP_SIZES[size]}`;
}

export function Kbd({
    children,
    size = "sm",
    active = false,
    className = "",
    ariaLabel,
}: {
    children: ReactNode;
    size?: "xs" | "sm" | "md";
    active?: boolean;
    className?: string;
    ariaLabel?: string;
}) {
    const wrapperDisplay = hasBaseDisplayOverride(className) ? "" : "inline-flex";

    if (typeof children === "string" || typeof children === "number") {
        const raw = String(children);
        const tokens = tokenizeShortcut(raw);
        if (tokens.length === 0) {
            return null;
        }
        const label = ariaLabel ?? raw.trim();
        const glyphSize = KBD_GLYPH_SIZES[size];
        const capCls = kbdCapClass(size, active);

        return (
            <span
                className={`${wrapperDisplay} shrink-0 items-center gap-1 align-middle whitespace-nowrap ${className}`.trim()}
                aria-label={label}
            >
                <span className="sr-only">{label}</span>
                {tokens.map((token, idx) => (
                    <kbd key={`${token}-${idx}`} aria-hidden="true" className={capCls}>
                        {renderKeyToken(token, glyphSize)}
                    </kbd>
                ))}
            </span>
        );
    }

    return (
        <kbd aria-label={ariaLabel} className={`${kbdCapClass(size, active)} ${className}`.trim()}>
            {children}
        </kbd>
    );
}

export function KbdChord({
    keys,
    size = "sm",
    active = false,
    className = "",
    ariaLabel,
}: {
    keys: string[];
    size?: "xs" | "sm" | "md";
    active?: boolean;
    className?: string;
    ariaLabel?: string;
}) {
    const tokens = keys.flatMap((key) => tokenizeShortcut(key));
    if (tokens.length === 0) {
        return null;
    }

    const label =
        ariaLabel ??
        keys
            .map((k) => k.trim())
            .filter(Boolean)
            .join(" ");
    const wrapperDisplay = hasBaseDisplayOverride(className) ? "" : "inline-flex";
    const glyphSize = KBD_GLYPH_SIZES[size];
    const capCls = kbdCapClass(size, active);

    return (
        <span
            className={`${wrapperDisplay} shrink-0 items-center gap-1 align-middle whitespace-nowrap ${className}`.trim()}
            aria-label={label}
        >
            <span className="sr-only">{label}</span>
            {tokens.map((token, idx) => (
                <kbd key={`${token}-${idx}`} aria-hidden="true" className={capCls}>
                    {renderKeyToken(token, glyphSize)}
                </kbd>
            ))}
        </span>
    );
}
