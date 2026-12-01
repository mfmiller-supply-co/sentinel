import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Resource } from "../api/client";
import { useSession } from "../auth/useSession";

function localCacheKey(userId: string, prefKey: string): string {
    return `sentinel.order.${userId}.${prefKey}.v1`;
}

function readLocalOrder(userId: string, prefKey: string): string[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = window.localStorage.getItem(localCacheKey(userId, prefKey));
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
        return [];
    }
}

function writeLocalOrder(userId: string, prefKey: string, order: string[]): void {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(localCacheKey(userId, prefKey), JSON.stringify(order));
    } catch {
        // ignore storage quota errors
    }
}

export function applyResourceOrder(items: Resource[], savedOrder: string[]): Resource[] {
    if (savedOrder.length === 0) return items;
    const rank = new Map<string, number>();
    savedOrder.forEach((id, idx) => rank.set(id, idx));
    return [...items].sort((a, b) => {
        const ra = rank.get(a.id);
        const rb = rank.get(b.id);
        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra !== undefined) return -1;
        if (rb !== undefined) return 1;
        return a.name.localeCompare(b.name);
    });
}

export function applyCameraOrder(cameras: Resource[], savedOrder: string[]): Resource[] {
    return applyResourceOrder(cameras, savedOrder);
}

export function useResourceOrder(prefKey: string, items: Resource[]) {
    const queryClient = useQueryClient();
    const { session } = useSession();
    const userId = session.user_id;
    const queryKey = useMemo(() => ["preference", prefKey, userId] as const, [prefKey, userId]);

    const { data: pref } = useQuery({
        queryKey,
        queryFn: async () => {
            const res = (await api.getPreference(prefKey)) as { order?: unknown };
            const list = Array.isArray(res?.order)
                ? res.order.filter((x): x is string => typeof x === "string")
                : [];
            if (list.length > 0) {
                writeLocalOrder(userId, prefKey, list);
            }
            return { order: list };
        },
        staleTime: 60_000,
    });

    const savedOrder = useMemo(() => {
        const serverOrder = pref?.order ?? [];
        return serverOrder.length > 0 ? serverOrder : readLocalOrder(userId, prefKey);
    }, [pref, prefKey, userId]);

    const ordered = useMemo(() => applyResourceOrder(items, savedOrder), [items, savedOrder]);

    const saveOrderMutation = useMutation({
        mutationFn: (order: string[]) => api.putPreference(prefKey, { schema_version: 1, order }),
        onMutate: async (order) => {
            writeLocalOrder(userId, prefKey, order);
            await queryClient.cancelQueries({ queryKey });
            const previous = queryClient.getQueryData<{ order: string[] }>(queryKey);
            queryClient.setQueryData(queryKey, { order });
            return { previous };
        },
        onError: (_err, _order, ctx) => {
            if (ctx?.previous) {
                queryClient.setQueryData(queryKey, ctx.previous);
                writeLocalOrder(userId, prefKey, ctx.previous.order);
            }
        },
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey });
        },
    });

    return {
        ordered,
        savedOrder,
        saveOrder: (order: string[]) => saveOrderMutation.mutate(order),
        isSaving: saveOrderMutation.isPending,
    };
}

export function useCameraOrder(cameras: Resource[]) {
    const { ordered, savedOrder, saveOrder, isSaving } = useResourceOrder("camera_order", cameras);
    return {
        orderedCameras: ordered,
        savedOrder,
        saveOrder,
        isSaving,
    };
}
