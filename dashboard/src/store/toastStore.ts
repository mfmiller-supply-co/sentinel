import { create } from "zustand";

export type ToastTone = "ok" | "err" | "info";

export interface ToastItem {
    id: number;
    tone: ToastTone;
    message: string;
}

interface ToastState {
    items: ToastItem[];
    push: (tone: ToastTone, message: string, durationMs?: number) => void;
    dismiss: (id: number) => void;
}

let nextToastId = 1;

export const useToastStore = create<ToastState>((set) => ({
    items: [],
    push: (tone, message, durationMs = 2800) => {
        const id = nextToastId++;
        set((state) => ({
            items: [...state.items.slice(-2), { id, tone, message }],
        }));
        if (typeof window !== "undefined") {
            window.setTimeout(() => {
                set((state) => ({
                    items: state.items.filter((t) => t.id !== id),
                }));
            }, durationMs);
        }
    },
    dismiss: (id) =>
        set((state) => ({
            items: state.items.filter((t) => t.id !== id),
        })),
}));

export const toast = {
    ok: (message: string, durationMs?: number) => useToastStore.getState().push("ok", message, durationMs),
    err: (message: string, durationMs?: number) =>
        useToastStore.getState().push("err", message, durationMs ?? 4200),
    info: (message: string, durationMs?: number) =>
        useToastStore.getState().push("info", message, durationMs),
};
