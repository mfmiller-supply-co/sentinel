import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { useToastStore } from "../store/toastStore";

export function ToastViewport() {
    const items = useToastStore((s) => s.items);
    const dismiss = useToastStore((s) => s.dismiss);

    if (items.length === 0) return null;

    return (
        <div
            aria-live="polite"
            className="pointer-events-none fixed right-3 bottom-[calc(max(0.8rem,env(safe-area-inset-bottom,0px))+5.25rem)] left-3 z-[120] flex flex-col items-center gap-2 md:right-6 md:bottom-6 md:left-auto md:items-end"
        >
            {items.map((item) => {
                const Icon = item.tone === "ok" ? CheckCircle2 : item.tone === "err" ? AlertTriangle : Info;
                const toneCls =
                    item.tone === "ok"
                        ? "border-[var(--status-ok)]/35 text-[var(--status-ok)]"
                        : item.tone === "err"
                          ? "border-[var(--status-err)]/40 text-[var(--status-err)]"
                          : "border-[var(--border-strong)] text-[var(--text-primary)]";
                return (
                    <div
                        key={item.id}
                        className={`sentinel-modal-in pointer-events-auto flex max-w-[min(420px,100%)] items-center gap-2.5 rounded-2xl border bg-[var(--bg-elevated)]/95 py-2.5 pr-2.5 pl-3.5 text-[13px] font-medium shadow-[var(--shadow-md)] backdrop-blur-xl ${toneCls}`}
                    >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="text-[var(--text-primary)]">{item.message}</span>
                        <button
                            type="button"
                            onClick={() => dismiss(item.id)}
                            aria-label="Dismiss"
                            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                );
            })}
        </div>
    );
}
