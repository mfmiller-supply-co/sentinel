import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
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
    children: ReactNode;
}) {
    const mobilePrefs = useMobilePrefs();
    const useNativeIosSwitch = mobilePrefs.hapticsEnabled && isLikelyIosTouchDevice() && !disabled;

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
                style={style}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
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
                    onChange={() => {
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

export function Kbd({
    children,
    size = "sm",
    active = false,
    className = "",
}: {
    children: ReactNode;
    size?: "xs" | "sm" | "md";
    active?: boolean;
    className?: string;
}) {
    const sizes: Record<"xs" | "sm" | "md", string> = {
        xs: "min-w-[18px] h-[18px] px-1 text-[10px]",
        sm: "min-w-[20px] h-[20px] px-1.5 text-[11px]",
        md: "min-w-[24px] h-[24px] px-1.5 text-[12px]",
    };
    return (
        <kbd
            className={`inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-[5px] border font-sans font-medium leading-none tracking-normal ${
                active
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "border-[var(--border-strong)]/75 bg-[var(--bg-surface)] text-[var(--text-secondary)] shadow-[inset_0_-1px_0_var(--border-strong)]"
            } ${sizes[size]} ${className}`}
        >
            {children}
        </kbd>
    );
}

export function KbdChord({
    keys,
    size = "sm",
    active = false,
    className = "",
}: {
    keys: string[];
    size?: "xs" | "sm" | "md";
    active?: boolean;
    className?: string;
}) {
    return (
        <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap ${className}`}>
            {keys.map((key, idx) => (
                <Kbd key={`${key}-${idx}`} size={size} active={active}>
                    {key}
                </Kbd>
            ))}
        </span>
    );
}
