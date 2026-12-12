import { useCallback, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";

type ModalSize = "sm" | "md" | "lg" | "xl";

const MODAL_SIZE_STYLES: Record<ModalSize, string> = {
    sm: "sm:w-[min(460px,92vw)]",
    md: "sm:w-[min(600px,92vw)]",
    lg: "sm:w-[min(740px,94vw)]",
    xl: "sm:w-[min(900px,95vw)]",
};

/**
 * Three-zone flagship modal / mobile bottom-sheet dialog:
 * - Pinned header with close control
 * - Independently scrollable body (zero nested scrollbars)
 * - Optional pinned footer so Save / Cancel buttons are ALWAYS visible and never cut off
 */
export function ModalDialog({
    open,
    onOpenChange,
    title,
    description,
    size = "md",
    mobileFullscreen = false,
    footer,
    children,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description?: ReactNode;
    size?: ModalSize;
    mobileFullscreen?: boolean;
    footer?: ReactNode;
    children: ReactNode;
}) {
    const closeModal = useCallback(() => onOpenChange(false), [onOpenChange]);
    const swipe = useSwipeToDismiss({
        onDismiss: closeModal,
        enabled: open,
        enableDetents: !mobileFullscreen,
        initialDetent: "large",
        mediumPeekRatio: 0.18,
        mobileOnly: true,
    });

    return (
        <Dialog.Root
            open={open}
            onOpenChange={(next) => {
                if (next) {
                    onOpenChange(true);
                } else {
                    swipe.dismissAnimated();
                }
            }}
        >
            <Dialog.Portal>
                <Dialog.Backdrop
                    ref={swipe.overlayRef}
                    className="sentinel-backdrop-in fixed inset-0 z-[85] bg-black/55 backdrop-blur-[4px]"
                />
                <Dialog.Popup
                    ref={swipe.sheetRef}
                    initialFocus={(openType) => {
                        const isCoarse =
                            openType === "touch" ||
                            (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
                        return isCoarse ? false : undefined;
                    }}
                    className={`sentinel-responsive-sheet-in sentinel-glass-sheet fixed right-0 bottom-0 left-0 z-[90] flex w-full max-w-[100vw] flex-col overflow-hidden rounded-t-[24px] sm:top-1/2 sm:right-auto sm:bottom-auto sm:left-1/2 sm:h-auto sm:max-h-[88dvh] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:border-[var(--border-strong)]/55 ${
                        mobileFullscreen
                            ? "h-[min(94dvh,calc(100dvh-env(safe-area-inset-top,0px)-8px))]"
                            : "max-h-[min(92dvh,calc(100dvh-env(safe-area-inset-top,0px)-16px))]"
                    } ${MODAL_SIZE_STYLES[size]}`}
                >
                    {/* Swipe Handle + Pinned Header */}
                    <div
                        ref={swipe.handleRef}
                        style={{ touchAction: "none" }}
                        className="shrink-0 select-none"
                    >
                        <div className="flex justify-center pt-2.5 pb-0.5 sm:hidden" aria-hidden="true">
                            <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                        </div>

                        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)]/70 px-5 py-3.5 sm:px-6 sm:py-4">
                            <div className="min-w-0">
                                <Dialog.Title className="text-[17px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-[16px]">
                                    {title}
                                </Dialog.Title>
                                {description && (
                                    <Dialog.Description
                                        render={<div />}
                                        className="mt-1 text-[13.5px] leading-relaxed text-[var(--text-secondary)] sm:text-xs"
                                    >
                                        {description}
                                    </Dialog.Description>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={swipe.dismissAnimated}
                                aria-label="Close"
                                className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:h-8 sm:w-8"
                            >
                                <X className="h-5 w-5 sm:h-4 sm:w-4" />
                            </button>
                        </div>
                    </div>

                    {/* Scrollable Body */}
                    <div
                        ref={swipe.bodyRef}
                        className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain ${
                            mobileFullscreen ? "px-4 py-3.5 sm:px-6 sm:py-5" : "px-5 py-4 sm:px-6 sm:py-5"
                        } ${footer ? "" : "pb-[max(1.5rem,env(safe-area-inset-bottom,0px))] sm:pb-5"}`}
                    >
                        {children}
                    </div>

                    {/* Pinned Footer (always visible, never scrolled out of view) */}
                    {footer && (
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45 px-5 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-3.5">
                            {footer}
                        </div>
                    )}
                </Dialog.Popup>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
