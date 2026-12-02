import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bookmark } from "lucide-react";
import { api } from "../api/client";
import { Button, ModalDialog } from "./ui";
import { toast } from "../store/toastStore";

const BOOKMARK_TAGS = [
    { id: "delivery", label: "Delivery" },
    { id: "package", label: "Package" },
    { id: "contractor", label: "Contractor" },
    { id: "visitor", label: "Visitor" },
    { id: "animal", label: "Animal" },
    { id: "security", label: "Security" },
    { id: "note", label: "Note" },
] as const;

export function CameraBookmarkModal({
    open,
    onOpenChange,
    cameras,
    defaultCameraId,
    timestampMs,
    eventId,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    cameras: Array<{ id: string; name: string }>;
    defaultCameraId: string;
    timestampMs: number;
    eventId?: string | null;
}) {
    const qc = useQueryClient();
    const [cameraId, setCameraId] = useState(defaultCameraId);
    const [tag, setTag] = useState<string>("delivery");
    const [title, setTitle] = useState("");
    const [note, setNote] = useState("");

    const resolvedCameraId = cameras.some((c) => c.id === cameraId)
        ? cameraId
        : defaultCameraId || cameras[0]?.id || "";

    const saveMut = useMutation({
        mutationFn: () =>
            api.createCameraBookmark({
                resource_id: resolvedCameraId,
                timestamp_ms: timestampMs,
                tag,
                title: title.trim() || `${tag.charAt(0).toUpperCase()}${tag.slice(1)} moment`,
                note: note.trim() || undefined,
                event_id: eventId ?? null,
            }),
        onSuccess: (created) => {
            toast.ok(`Saved bookmark "${created.title}"`);
            setTitle("");
            setNote("");
            onOpenChange(false);
            void qc.invalidateQueries({ queryKey: ["camera-bookmarks"] });
            void qc.invalidateQueries({ queryKey: ["daily-briefing"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save bookmark");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!resolvedCameraId) return;
        saveMut.mutate();
    };

    const tsLabel = new Date(timestampMs).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
    });

    return (
        <ModalDialog
            open={open}
            onOpenChange={onOpenChange}
            size="sm"
            title="Bookmark Timeline Moment"
            description={`Pin ${tsLabel} with an incident tag and quick note for instant replay later.`}
        >
            <form onSubmit={handleSubmit} className="space-y-3">
                {cameras.length > 1 && (
                    <div>
                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">Camera</label>
                        <select
                            value={resolvedCameraId}
                            onChange={(e) => setCameraId(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                        >
                            {cameras.map((c) => (
                                <option key={c.id} value={c.id}>
                                    {c.name}
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                <div>
                    <label className="mb-1.5 block text-xs text-[var(--text-secondary)]">Tag</label>
                    <div className="flex flex-wrap gap-1.5">
                        {BOOKMARK_TAGS.map((t) => (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setTag(t.id)}
                                className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition ${
                                    tag === t.id
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {t.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div>
                    <label className="mb-1 block text-xs text-[var(--text-secondary)]">Title</label>
                    <input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="e.g. UPS dropped off box on porch"
                        required
                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                    />
                </div>

                <div>
                    <label className="mb-1 block text-xs text-[var(--text-muted)]">Notes (optional)</label>
                    <textarea
                        rows={2}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Additional context, vehicle description, contractor name…"
                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                    />
                </div>

                <div className="flex justify-end gap-2 pt-1">
                    <Button type="button" size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button type="submit" size="sm" variant="primary" disabled={saveMut.isPending}>
                        <Bookmark className="h-3.5 w-3.5" />
                        {saveMut.isPending ? "Saving…" : "Save Bookmark"}
                    </Button>
                </div>
            </form>
        </ModalDialog>
    );
}
