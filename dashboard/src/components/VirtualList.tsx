import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

function findScrollParent(node: HTMLElement | null): HTMLElement | null {
    let cur = node?.parentElement ?? null;
    while (cur) {
        const style = window.getComputedStyle(cur);
        const overflowY = style.overflowY;
        if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
            return cur;
        }
        cur = cur.parentElement;
    }
    return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/**
 * Reusable virtualized vertical list powered by `@tanstack/react-virtual`.
 *
 * Automatically attaches to either an explicit `scrollElementRef` or the nearest
 * scrollable ancestor (such as AppShell's `<main className="overflow-y-auto">`) so
 * pages keep natural single-scroller ergonomics while only mounting rows near the
 * viewport. Lists at or below `virtualizeThreshold` render directly with zero overhead.
 */
export function VirtualList<T>({
    items,
    estimateSize,
    getItemKey,
    renderItem,
    overscan = 6,
    virtualizeThreshold = 24,
    scrollElementRef,
    className = "",
    itemClassName = "",
}: {
    items: readonly T[];
    estimateSize: number;
    getItemKey: (item: T, index: number) => string | number;
    renderItem: (item: T, index: number) => ReactNode;
    overscan?: number;
    virtualizeThreshold?: number;
    scrollElementRef?: React.RefObject<HTMLElement | null>;
    className?: string;
    itemClassName?: string;
}) {
    const listRef = useRef<HTMLDivElement | null>(null);
    const [scrollMargin, setScrollMargin] = useState(0);
    const shouldVirtualize = items.length > virtualizeThreshold;

    const getScrollElement = useCallback(() => {
        if (scrollElementRef) {
            return scrollElementRef.current;
        }
        return findScrollParent(listRef.current);
    }, [scrollElementRef]);

    useLayoutEffect(() => {
        if (!shouldVirtualize) return;
        const listEl = listRef.current;
        const scrollEl = getScrollElement();
        if (!listEl || !scrollEl) return;

        const updateMargin = () => {
            if (scrollElementRef && scrollEl === listEl.parentElement) {
                setScrollMargin(listEl.offsetTop);
                return;
            }
            const listRect = listEl.getBoundingClientRect();
            const scrollRect = scrollEl.getBoundingClientRect();
            const nextMargin = Math.max(0, Math.round(listRect.top - scrollRect.top + scrollEl.scrollTop));
            setScrollMargin((prev) => (Math.abs(prev - nextMargin) > 1 ? nextMargin : prev));
        };

        updateMargin();
        const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateMargin) : null;
        ro?.observe(scrollEl);
        window.addEventListener("resize", updateMargin);
        return () => {
            ro?.disconnect();
            window.removeEventListener("resize", updateMargin);
        };
    }, [shouldVirtualize, getScrollElement, scrollElementRef, items.length]);

    const virtualizer = useVirtualizer({
        count: shouldVirtualize ? items.length : 0,
        getScrollElement,
        estimateSize: () => estimateSize,
        overscan,
        scrollMargin,
        getItemKey: (index) => {
            const item = items[index];
            return item !== undefined ? getItemKey(item, index) : index;
        },
    });

    if (!shouldVirtualize) {
        return (
            <div ref={listRef} className={className}>
                {items.map((item, idx) => (
                    <div key={getItemKey(item, idx)} className={itemClassName}>
                        {renderItem(item, idx)}
                    </div>
                ))}
            </div>
        );
    }

    const virtualRows = virtualizer.getVirtualItems();

    return (
        <div
            ref={listRef}
            className={className}
            style={{
                position: "relative",
                width: "100%",
                height: `${virtualizer.getTotalSize()}px`,
            }}
        >
            {virtualRows.map((vRow) => {
                const item = items[vRow.index];
                if (item === undefined) return null;
                return (
                    <div
                        key={vRow.key}
                        data-index={vRow.index}
                        ref={virtualizer.measureElement}
                        className={itemClassName}
                        style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            transform: `translateY(${vRow.start - virtualizer.options.scrollMargin}px)`,
                        }}
                    >
                        {renderItem(item, vRow.index)}
                    </div>
                );
            })}
        </div>
    );
}
