import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FolderPlus, Lightbulb, Save, Sparkles, X } from "lucide-react";
import { api, type Resource } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { resolveLightRoomName } from "./LightControls";
import { Badge, Button, ModalDialog } from "./ui";

const PRESET_ROOMS = [
    "Master",
    "Living Room",
    "Office",
    "Nursery",
    "Kitchen",
    "Guest Room",
    "Hallway",
    "Porch",
    "Basement",
];

export function HueLightEditModal({
    light,
    currentRoom = "",
    existingRooms = [],
    onClose,
}: {
    light: Resource | null;
    currentRoom?: string;
    existingRooms?: string[];
    onClose: () => void;
}) {
    const qc = useQueryClient();
    const initialRoom = light ? resolveLightRoomName(light) || currentRoom.trim() : currentRoom.trim();

    const [name, setName] = useState(light?.name ?? "");
    const [room, setRoom] = useState(initialRoom);
    const [saving, setSaving] = useState(false);
    const [blinking, setBlinking] = useState(false);

    const roomSuggestions = useMemo(() => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const r of [...existingRooms, ...PRESET_ROOMS]) {
            const trimmed = r.trim();
            if (!trimmed) continue;
            const key = trimmed.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(trimmed);
        }
        return out;
    }, [existingRooms]);

    if (!light) return null;

    const handleBlink = async () => {
        setBlinking(true);
        hapticTap("light");
        try {
            await api.executeCommand({
                resource_id: light.id,
                command_name: "light.identify",
                input: {},
            });
            toast.ok(`Blinked "${light.name}"`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not identify light");
        } finally {
            setBlinking(false);
        }
    };

    const handleSave = async () => {
        const cleanName = name.trim();
        const cleanRoom = room.trim();
        if (!cleanName) {
            toast.err("Enter a light name");
            return;
        }
        const nameChanged = cleanName !== light.name.trim();
        const wantsClearRoom = cleanRoom.length === 0 && initialRoom.length > 0;
        const roomChanged = cleanRoom.length > 0 && cleanRoom.toLowerCase() !== initialRoom.toLowerCase();
        if (!nameChanged && !roomChanged && !wantsClearRoom) {
            onClose();
            return;
        }
        setSaving(true);
        hapticTap("medium");
        try {
            if (nameChanged) {
                await api.executeCommand({
                    resource_id: light.id,
                    command_name: "light.set_label",
                    input: { name: cleanName },
                });
            }
            if (wantsClearRoom) {
                await api.executeCommand({
                    resource_id: light.id,
                    command_name: "light.set_room",
                    input: { clear_room: true },
                });
            } else if (roomChanged) {
                await api.executeCommand({
                    resource_id: light.id,
                    command_name: "light.set_room",
                    input: { room_name: cleanRoom },
                });
            }
            hapticTap("success");
            toast.ok(
                wantsClearRoom
                    ? `Removed "${cleanName}" from ${initialRoom}`
                    : roomChanged
                      ? `Updated "${cleanName}" → ${cleanRoom}`
                      : `Renamed light to "${cleanName}"`,
            );
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["resource", light.id] });
            onClose();
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to update light");
        } finally {
            setSaving(false);
        }
    };

    return (
        <ModalDialog
            open={Boolean(light)}
            size="md"
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
            title={light.name}
            description="Updates light name and room assignment directly on your lighting controller."
        >
            <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <Lightbulb className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                {light.model ?? light.manufacturer ?? "Smart Light"}
                            </div>
                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                {initialRoom ? `Currently in ${initialRoom}` : "No Room (Unassigned)"}
                            </div>
                        </div>
                    </div>
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={blinking}
                        onClick={() => void handleBlink()}
                    >
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {blinking ? "Blinking…" : "Identify"}
                    </Button>
                </div>

                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Light Name
                        </label>
                        <input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Office Lamp, Living Room Floor"
                            className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                        />
                    </div>

                    <div>
                        <div className="mb-1 flex items-center justify-between gap-2">
                            <label className="flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)]">
                                <FolderPlus className="h-3.5 w-3.5 text-[var(--accent)]" />
                                Move to Room
                            </label>
                            <Badge tone="neutral">Creates room if new</Badge>
                        </div>
                        <input
                            value={room}
                            onChange={(e) => setRoom(e.target.value)}
                            placeholder="Leave empty for No Room, or enter a room name"
                            className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                        />
                        <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                                type="button"
                                onClick={() => setRoom("")}
                                className={`inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded-full border px-3 text-xs font-medium transition active:scale-95 ${
                                    room.trim() === ""
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <X className="h-3 w-3" />
                                No Room
                            </button>
                            {roomSuggestions.map((rm) => {
                                const active = room.trim().toLowerCase() === rm.toLowerCase();
                                return (
                                    <button
                                        key={rm}
                                        type="button"
                                        onClick={() => setRoom(rm)}
                                        className={`min-h-[32px] cursor-pointer rounded-full border px-3 text-xs font-medium transition active:scale-95 ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {rm}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                <div className="flex gap-2 pt-1">
                    <Button variant="ghost" onClick={onClose} className="min-h-[44px] flex-1 sm:flex-none">
                        Cancel
                    </Button>
                    <Button
                        variant="primary"
                        disabled={saving || !name.trim()}
                        onClick={() => void handleSave()}
                        className="min-h-[44px] flex-1"
                    >
                        <Save className="h-4 w-4" />
                        {saving ? "Saving…" : "Save Changes"}
                    </Button>
                </div>
            </div>
        </ModalDialog>
    );
}
