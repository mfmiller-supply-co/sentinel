import { useEffect, useState } from "react";

export interface VisualViewportKeyboardState {
    keyboardOpen: boolean;
    keyboardHeight: number;
    viewportHeight: number;
    viewportOffsetTop: number;
}

function isTextInputElement(el: Element | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
        const type = (el.getAttribute("type") || "text").toLowerCase();
        return ![
            "checkbox",
            "radio",
            "range",
            "button",
            "submit",
            "reset",
            "color",
            "file",
            "hidden",
        ].includes(type);
    }
    return false;
}

function isMobileViewport(): boolean {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 768;
}

export function dismissMobileKeyboard(): void {
    if (typeof document === "undefined") return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && isTextInputElement(active)) {
        active.blur();
    }
}

/**
 * Tracks iOS/Android software keyboard visibility via `window.visualViewport` + focus heuristics
 * and writes `--sentinel-kb-height`, `--sentinel-vvh`, and `data-keyboard-open` onto `<html>`.
 */
export function useVisualViewportKeyboard(): VisualViewportKeyboardState {
    const [state, setState] = useState<VisualViewportKeyboardState>(() => ({
        keyboardOpen: false,
        keyboardHeight: 0,
        viewportHeight:
            typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 0,
        viewportOffsetTop:
            typeof window !== "undefined" ? Math.round(window.visualViewport?.offsetTop ?? 0) : 0,
    }));

    useEffect(() => {
        if (typeof window === "undefined") return;
        let rafId = 0;

        const measure = () => {
            if (rafId) window.cancelAnimationFrame(rafId);
            rafId = window.requestAnimationFrame(() => {
                const mobile = isMobileViewport();
                const vv = window.visualViewport;
                const innerH = window.innerHeight;
                const vvh = vv ? Math.round(vv.height) : innerH;
                const offsetTop = vv ? Math.round(vv.offsetTop) : 0;
                const rawDiff = Math.max(0, innerH - vvh - offsetTop);
                const focusedText = isTextInputElement(document.activeElement);
                const kbOpen = mobile && (rawDiff > 110 || (focusedText && rawDiff > 40) || focusedText);
                const kbHeight = kbOpen ? rawDiff : 0;

                const root = document.documentElement;
                root.style.setProperty("--sentinel-kb-height", `${kbHeight}px`);
                root.style.setProperty("--sentinel-vvh", `${vvh}px`);
                root.style.setProperty("--sentinel-vv-top", `${offsetTop}px`);
                root.dataset.keyboardOpen = kbOpen ? "true" : "false";

                setState((prev) =>
                    prev.keyboardOpen === kbOpen &&
                    prev.keyboardHeight === kbHeight &&
                    prev.viewportHeight === vvh &&
                    prev.viewportOffsetTop === offsetTop
                        ? prev
                        : {
                              keyboardOpen: kbOpen,
                              keyboardHeight: kbHeight,
                              viewportHeight: vvh,
                              viewportOffsetTop: offsetTop,
                          },
                );
            });
        };

        measure();
        const vv = window.visualViewport;
        vv?.addEventListener("resize", measure);
        vv?.addEventListener("scroll", measure);
        window.addEventListener("resize", measure);
        window.addEventListener("focusin", measure);
        window.addEventListener("focusout", measure);

        return () => {
            if (rafId) window.cancelAnimationFrame(rafId);
            vv?.removeEventListener("resize", measure);
            vv?.removeEventListener("scroll", measure);
            window.removeEventListener("resize", measure);
            window.removeEventListener("focusin", measure);
            window.removeEventListener("focusout", measure);
        };
    }, []);

    return state;
}
