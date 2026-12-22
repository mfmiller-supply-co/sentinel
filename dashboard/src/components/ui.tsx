import { useCallback, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { getScrollOffsetSum, wasRecentlyScrolling } from "../lib/touchScrollGuard";
import { useMobilePrefs } from "../pwa/mobilePreferences";
import { hapticTap, isLikelyIosTouchDevice } from "../pwa/nativeCapabilities";

export { ModalDialog } from "./ModalDialog";
export {
    ArrowDownGlyph,
    ArrowLeftGlyph,
    ArrowRightGlyph,
    ArrowUpGlyph,
    CmdGlyph,
    CtrlGlyph,
    HapticTapButton,
    Kbd,
    KbdChord,
    OptionGlyph,
    ReturnGlyph,
    ShiftGlyph,
    StatusDot,
} from "./shellPrimitives";

type Tone = "neutral" | "ok" | "warn" | "err" | "info" | "accent";

const TONE_STYLES: Record<Tone, string> = {
    neutral: "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
    ok: "bg-[var(--status-ok-bg)] text-[var(--status-ok)] border-transparent",
    warn: "bg-[var(--status-warn-bg)] text-[var(--status-warn)] border-transparent",
    err: "bg-[var(--status-err-bg)] text-[var(--status-err)] border-transparent",
    info: "bg-[var(--status-info-bg)] text-[var(--status-info)] border-transparent",
    accent: "bg-[var(--accent-soft)] text-[var(--accent)] border-transparent",
};

export function Badge({
    children,
    tone = "neutral",
    className = "",
}: {
    children: ReactNode;
    tone?: Tone;
    className?: string;
}) {
    return (
        <span
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[12px] font-medium tracking-tight sm:text-[11px] ${TONE_STYLES[tone]} ${className}`}
        >
            {children}
        </span>
    );
}

/**
 * Tactile spring-physics iOS-style pill switch:
 * - Elastic squash-and-stretch capsule on press (anchored on the active edge)
 * - Spring overshoot glide when toggling
 * - Touch slide-to-toggle with haptic feedback
 */
export function IosSwitch({
    checked,
    onChange,
    disabled = false,
    ariaLabel,
    size = "md",
}: {
    checked: boolean;
    onChange: (next: boolean) => void;
    disabled?: boolean;
    ariaLabel: string;
    size?: "sm" | "md";
}) {
    const [pressed, setPressed] = useState(false);
    const dragRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        startScroll: number;
        startedAfterScroll: boolean;
        engaged: boolean;
        aborted: boolean;
        slid: boolean;
        lastChecked: boolean;
    } | null>(null);
    const nativeTouchRef = useRef<{
        startX: number;
        startY: number;
        startScroll: number;
        startedAfterScroll: boolean;
        movedVertically: boolean;
    } | null>(null);

    const switchInputRef = useCallback((el: HTMLInputElement | null) => {
        if (el) el.setAttribute("switch", "");
    }, []);

    const trackW = size === "sm" ? 48 : 54;
    const trackH = size === "sm" ? 28 : 32;
    const baseThumb = size === "sm" ? 22 : 26;
    const stretchedThumb = size === "sm" ? 25 : 30;
    const pad = 3;

    const thumbW = pressed ? stretchedThumb : baseThumb;
    const thumbX = checked ? trackW - pad - thumbW : pad;
    const mobilePrefs = useMobilePrefs();
    const useNativeIosSwitch = mobilePrefs.hapticsEnabled && isLikelyIosTouchDevice();

    // On iPhone/iPad (iOS 17.4–26.5+), back the visual spring switch with a real direct-touch
    // `<input type="checkbox" switch>` so every physical tap or slide natively fires the Taptic Engine!
    if (useNativeIosSwitch) {
        return (
            <label
                data-checked={checked ? "true" : "false"}
                data-pressed="false"
                style={{ width: `${trackW}px`, height: `${trackH}px`, touchAction: "pan-y" }}
                onClick={(e) => e.stopPropagation()}
                className={`sentinel-switch relative inline-flex shrink-0 ${
                    disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
                }`}
            >
                <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    aria-label={ariaLabel}
                    ref={switchInputRef}
                    onPointerDown={(e) => {
                        if (disabled) return;
                        e.stopPropagation();
                        nativeTouchRef.current = {
                            startX: e.clientX,
                            startY: e.clientY,
                            startScroll: getScrollOffsetSum(e.currentTarget),
                            startedAfterScroll: wasRecentlyScrolling(200),
                            movedVertically: false,
                        };
                    }}
                    onPointerMove={(e) => {
                        const nt = nativeTouchRef.current;
                        if (!nt) return;
                        const dy = Math.abs(e.clientY - nt.startY);
                        const dx = Math.abs(e.clientX - nt.startX);
                        if (dy > 6 && dy >= dx) {
                            nt.movedVertically = true;
                        }
                    }}
                    onPointerCancel={() => {
                        nativeTouchRef.current = null;
                    }}
                    onChange={(e) => {
                        e.stopPropagation();
                        const nt = nativeTouchRef.current;
                        nativeTouchRef.current = null;
                        if (nt) {
                            const scrollDelta = Math.abs(
                                getScrollOffsetSum(e.currentTarget) - nt.startScroll,
                            );
                            if (nt.startedAfterScroll || nt.movedVertically || scrollDelta >= 2) {
                                return;
                            }
                        } else if (wasRecentlyScrolling(160)) {
                            return;
                        }
                        onChange(e.target.checked);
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
                        touchAction: "pan-y",
                        cursor: disabled ? "not-allowed" : "pointer",
                        WebkitTapHighlightColor: "transparent",
                        zIndex: 2,
                    }}
                />
                <span
                    aria-hidden="true"
                    style={{
                        width: `${baseThumb}px`,
                        height: `${baseThumb}px`,
                        transform: `translate3d(${checked ? trackW - pad - baseThumb : pad}px, 0, 0)`,
                    }}
                    className="sentinel-switch-thumb pointer-events-none"
                />
            </label>
        );
    }

    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={ariaLabel}
            disabled={disabled}
            data-checked={checked ? "true" : "false"}
            data-pressed={pressed ? "true" : "false"}
            style={{ width: `${trackW}px`, height: `${trackH}px`, touchAction: "pan-y" }}
            onPointerDown={(e) => {
                if (disabled) return;
                e.stopPropagation();
                if (e.pointerType === "touch") {
                    dragRef.current = {
                        pointerId: e.pointerId,
                        startX: e.clientX,
                        startY: e.clientY,
                        startScroll: getScrollOffsetSum(e.currentTarget),
                        startedAfterScroll: wasRecentlyScrolling(200),
                        engaged: false,
                        aborted: false,
                        slid: false,
                        lastChecked: checked,
                    };
                } else {
                    setPressed(true);
                }
            }}
            onPointerMove={(e) => {
                const drag = dragRef.current;
                if (!drag || drag.aborted || e.pointerId !== drag.pointerId) return;
                const dx = e.clientX - drag.startX;
                const dy = e.clientY - drag.startY;
                const scrollMoved = Math.abs(getScrollOffsetSum(e.currentTarget) - drag.startScroll) >= 2;
                if (!drag.engaged) {
                    if (scrollMoved || (Math.abs(dy) >= 6 && Math.abs(dy) >= Math.abs(dx))) {
                        drag.aborted = true;
                        setPressed(false);
                        return;
                    }
                    if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
                    drag.engaged = true;
                    setPressed(true);
                    try {
                        e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                        // ignore synthetic capture failure
                    }
                }
                const target = dx > 0;
                if (target !== drag.lastChecked) {
                    drag.slid = true;
                    drag.lastChecked = target;
                    hapticTap();
                    onChange(target);
                }
            }}
            onPointerUp={(e) => {
                setPressed(false);
                if (dragRef.current && e.pointerId === dragRef.current.pointerId) {
                    const snap = dragRef.current;
                    if (snap.slid || snap.aborted) {
                        // Suppress trailing synthetic click after touch-drag flip or aborted vertical scroll
                        window.setTimeout(() => {
                            if (dragRef.current === snap) {
                                dragRef.current = null;
                            }
                        }, 80);
                    } else {
                        const scrollMoved =
                            Math.abs(getScrollOffsetSum(e.currentTarget) - snap.startScroll) >= 2;
                        if (snap.startedAfterScroll || scrollMoved) {
                            snap.aborted = true;
                            window.setTimeout(() => {
                                if (dragRef.current === snap) {
                                    dragRef.current = null;
                                }
                            }, 80);
                        } else {
                            dragRef.current = null;
                        }
                    }
                }
            }}
            onPointerCancel={() => {
                setPressed(false);
                dragRef.current = null;
            }}
            onPointerLeave={() => {
                if (!dragRef.current) {
                    setPressed(false);
                }
            }}
            onClick={(e) => {
                e.stopPropagation();
                if (dragRef.current?.slid || dragRef.current?.aborted) {
                    dragRef.current = null;
                    return;
                }
                if (wasRecentlyScrolling(160)) {
                    return;
                }
                setPressed(false);
                hapticTap();
                onChange(!checked);
            }}
            className="sentinel-switch cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
        >
            <span
                aria-hidden="true"
                style={{
                    width: `${thumbW}px`,
                    height: `${baseThumb}px`,
                    transform: `translate3d(${thumbX}px, 0, 0)`,
                }}
                className="sentinel-switch-thumb"
            />
        </button>
    );
}

/**
 * Animated bubbly-elastic sliding segmented control:
 * - Outer track glides with spring overshoot
 * - Inner capsule performs a liquid squash-and-stretch hop on every switch
 */
export function SegmentedControl<T extends string>({
    options,
    value,
    onChange,
    ariaLabel,
    tone = "surface",
    size = "md",
    pill = false,
    scrollable,
    className = "",
}: {
    options: ReadonlyArray<{
        value: T;
        label: ReactNode;
        activeTone?: "surface" | "accent" | "ok";
    }>;
    value: T;
    onChange: (next: T) => void;
    ariaLabel?: string;
    tone?: "surface" | "accent" | "ok";
    size?: "xs" | "sm" | "md";
    pill?: boolean;
    scrollable?: boolean;
    className?: string;
}) {
    const [hopPhase, setHopPhase] = useState<"idle" | "a" | "b">("idle");
    const activeIndex = Math.max(
        0,
        options.findIndex((opt) => opt.value === value),
    );
    const activeOpt = options[activeIndex];
    const resolvedTone = activeOpt?.activeTone ?? tone;
    const count = Math.max(1, options.length);
    const useScrollable = scrollable ?? count >= 4;

    if (useScrollable) {
        return (
            <div
                role="tablist"
                aria-label={ariaLabel}
                className={`no-scrollbar flex max-w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 ${
                    size === "xs" ? "p-0.5" : "p-1"
                } ${pill ? "rounded-full" : "rounded-xl"} ${className}`}
            >
                {options.map((opt) => {
                    const isActive = opt.value === value;
                    const optTone = opt.activeTone ?? tone;
                    const activeSurface =
                        optTone === "accent"
                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                            : optTone === "ok"
                              ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                              : "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs";
                    const btnSize =
                        size === "xs"
                            ? "min-h-[24px] px-2.5 text-[11px]"
                            : size === "sm"
                              ? "min-h-[30px] px-3 text-[11.5px]"
                              : "min-h-[36px] px-3.5 text-xs";
                    return (
                        <button
                            key={opt.value}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => {
                                if (!isActive) {
                                    hapticTap();
                                    onChange(opt.value);
                                }
                            }}
                            className={`inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap font-semibold transition-all duration-150 ${
                                pill ? "rounded-full" : "rounded-lg"
                            } ${btnSize} ${
                                isActive
                                    ? activeSurface
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {opt.label}
                        </button>
                    );
                })}
            </div>
        );
    }

    return (
        <div
            role="tablist"
            aria-label={ariaLabel}
            className={`max-w-full min-w-0 overflow-hidden border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 ${
                size === "xs" ? "p-0.5" : "p-1"
            } ${pill ? "rounded-full" : "rounded-xl"} ${className}`}
        >
            <div
                style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
                className="relative grid w-full items-center"
            >
                <div
                    aria-hidden="true"
                    style={{
                        width: `${100 / count}%`,
                        transform: `translate3d(${activeIndex * 100}%, 0, 0)`,
                    }}
                    className="sentinel-seg-track pointer-events-none absolute inset-y-0 left-0 z-0"
                >
                    <div
                        data-tone={resolvedTone}
                        data-hop={hopPhase === "idle" ? undefined : hopPhase}
                        className={`sentinel-seg-thumb ${pill ? "!rounded-full" : ""}`}
                    />
                </div>
                {options.map((opt) => {
                    const isActive = opt.value === value;
                    const optTone = opt.activeTone ?? tone;
                    const activeText =
                        optTone === "accent"
                            ? "text-[var(--accent-fg)]"
                            : optTone === "ok"
                              ? "text-[var(--status-ok)]"
                              : "text-[var(--text-primary)]";
                    const btnSize =
                        size === "xs"
                            ? "min-h-[24px] px-2 text-[11px]"
                            : size === "sm"
                              ? "min-h-[30px] px-2.5 text-[11.5px]"
                              : "min-h-[36px] px-3 text-xs";
                    return (
                        <button
                            key={opt.value}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => {
                                if (!isActive) {
                                    hapticTap();
                                    setHopPhase((p) => (p === "a" ? "b" : "a"));
                                    onChange(opt.value);
                                }
                            }}
                            className={`relative z-10 inline-flex min-w-0 cursor-pointer items-center justify-center gap-1.5 overflow-hidden text-ellipsis whitespace-nowrap rounded-lg font-semibold transition-colors duration-200 ${btnSize} ${
                                isActive
                                    ? activeText
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {opt.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export function Button({
    variant = "secondary",
    size = "md",
    className = "",
    ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: "primary" | "secondary" | "ghost" | "danger";
    size?: "sm" | "md";
}) {
    const variantCls =
        variant === "primary"
            ? "sentinel-btn-primary text-[var(--accent-fg)] border-transparent"
            : variant === "danger"
              ? "bg-[var(--status-err-bg)] text-[var(--status-err)] border-[var(--status-err)]/30 hover:border-[var(--status-err)]/55 hover:brightness-105"
              : variant === "ghost"
                ? "bg-transparent text-[var(--text-secondary)] border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                : "bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-subtle)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1px_2px_rgba(0,0,0,0.12)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]";
    const sizeCls =
        size === "sm"
            ? "min-h-[44px] px-3.5 text-[13.5px] lg:min-h-[36px] lg:px-3 lg:text-[13px]"
            : "min-h-[44px] px-4 text-[14.5px] lg:min-h-[40px] lg:px-4 lg:text-[13.5px]";

    return (
        <button
            type="button"
            {...props}
            className={`sentinel-btn inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border font-medium disabled:cursor-not-allowed disabled:opacity-45 ${variantCls} ${sizeCls} ${className}`}
        />
    );
}

/**
 * Consistent, tactile back navigation control used across detail pages.
 * Renders a crisp pill button with keyboard-only focus ring and optional
 * muted breadcrumb trail beside it so hover/focus bounds stay clean.
 */
export function BackLink({
    to,
    params,
    search,
    onClick,
    label,
    trail,
    className = "",
}: {
    to?: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    onClick?: () => void;
    label: string;
    trail?: string;
    className?: string;
}) {
    const pillCls =
        "sentinel-btn group inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3.5 pl-2.5 text-[13.5px] font-medium text-[var(--text-secondary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1px_2px_rgba(0,0,0,0.08)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:border-[var(--accent)]/60 focus-visible:ring-2 focus-visible:ring-[var(--accent)]/35 focus-visible:shadow-none sm:min-h-0 sm:h-8 sm:pr-3 sm:pl-2 sm:text-[12.5px]";

    const inner = (
        <>
            <ChevronLeft className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover:-translate-x-0.5 group-hover:text-[var(--text-primary)] sm:h-3.5 sm:w-3.5" />
            <span>{label}</span>
        </>
    );

    return (
        <div className={`inline-flex min-w-0 items-center gap-2 ${className}`}>
            {to ? (
                <Link to={to as never} params={params as never} search={search as never} className={pillCls}>
                    {inner}
                </Link>
            ) : (
                <button type="button" onClick={onClick} className={pillCls}>
                    {inner}
                </button>
            )}
            {trail && (
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] text-[var(--text-muted)] sm:text-[12.5px]">
                    <span aria-hidden="true" className="opacity-45">
                        /
                    </span>
                    <span className="truncate font-medium text-[var(--text-secondary)]">{trail}</span>
                </span>
            )}
        </div>
    );
}

export function Section({
    title,
    subtitle,
    actions,
    children,
    className = "",
}: {
    title?: string;
    subtitle?: string;
    actions?: ReactNode;
    children: ReactNode;
    className?: string;
}) {
    return (
        <section
            className={`sentinel-surface-card max-w-full min-w-0 overflow-hidden rounded-2xl sm:rounded-[var(--radius-md)] ${className}`}
        >
            {(title || actions) && (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 px-4 pt-3.5 pb-1 sm:border-b sm:border-[var(--border-subtle)]/65 sm:px-5 sm:py-3.5">
                    <div className="min-w-0">
                        {title && (
                            <h2 className="text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-[13.5px]">
                                {title}
                            </h2>
                        )}
                        {subtitle && (
                            <p className="mt-0.5 text-[13px] leading-snug text-[var(--text-muted)] sm:text-xs">
                                {subtitle}
                            </p>
                        )}
                    </div>
                    {actions && (
                        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>
                    )}
                </div>
            )}
            <div className="min-w-0 p-4 sm:p-5">{children}</div>
        </section>
    );
}

export function PageHeader({
    title,
    description,
    actions,
}: {
    title: string;
    description?: string;
    actions?: ReactNode;
}) {
    const hasMobileContent = Boolean(description || actions);
    return (
        <div
            className={`${
                hasMobileContent ? "mb-3.5 flex" : "hidden md:flex"
            } min-w-0 flex-wrap items-end justify-between gap-3 md:mb-6 md:gap-4`}
        >
            <div className="min-w-0">
                <h1 className="hidden text-[24px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                    {title}
                </h1>
                {description && (
                    <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--text-muted)] md:mt-1 md:text-[13px] md:text-[var(--text-secondary)]">
                        {description}
                    </p>
                )}
            </div>
            {actions && <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
    );
}

export function MetricStrip({
    items,
}: {
    items: Array<{ label: string; value: string | number; hint?: string; tone?: Tone }>;
}) {
    return (
        <div className="sentinel-surface-card grid max-w-full min-w-0 grid-cols-2 gap-px overflow-hidden rounded-[var(--radius-md)] bg-[var(--border-subtle)] sm:grid-cols-4">
            {items.map((item) => (
                <div key={item.label} className="min-w-0 bg-[var(--bg-surface)] px-4 py-3.5 sm:py-3.5">
                    <div className="truncate text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] sm:text-[10.5px]">
                        {item.label}
                    </div>
                    <div className="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="truncate tabular-nums font-mono text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-xl">
                            {item.value}
                        </span>
                        {item.hint && (
                            <span className="truncate text-[13px] text-[var(--text-muted)] sm:text-xs">
                                {item.hint}
                            </span>
                        )}
                    </div>
                </div>
            ))}
        </div>
    );
}

export function EmptyState({
    title,
    description,
    action,
}: {
    title: string;
    description: string;
    action?: ReactNode;
}) {
    return (
        <div className="flex flex-col items-center justify-center rounded-[var(--radius-md)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-6 py-10 text-center">
            <p className="text-[13.5px] font-semibold text-[var(--text-primary)]">{title}</p>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">{description}</p>
            {action && <div className="mt-4">{action}</div>}
        </div>
    );
}

export function healthTone(health: string): Tone {
    if (health === "healthy" || health === "running" || health === "fresh") return "ok";
    if (health === "degraded" || health === "reconnecting" || health === "stale" || health === "restarting") {
        return "warn";
    }
    if (health === "unreachable" || health === "failed" || health === "offline" || health === "quarantined") {
        return "err";
    }
    return "neutral";
}

export function formatAppleHomeMode(mode: string): { label: string; tone: Tone } {
    switch (mode) {
        case "native_direct":
            return { label: "Apple Home Native", tone: "ok" };
        case "bridged_by_sentinel":
            return { label: "Bridged by Sentinel", tone: "accent" };
        case "eligible_not_published":
            return { label: "Eligible (Unpublished)", tone: "neutral" };
        default:
            return { label: "Infrastructure", tone: "neutral" };
    }
}

export function formatBytes(bytes: number): string {
    if (bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let val = bytes;
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
        val /= 1024;
        i += 1;
    }
    return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
