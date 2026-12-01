import { useState } from "react";
import { useHotkeyRecorder, type Hotkey } from "@tanstack/react-hotkeys";
import { AlertTriangle, Keyboard, RotateCcw } from "lucide-react";
import {
    SHORTCUT_DEFINITIONS,
    detectShortcutConflicts,
    formatShortcutParts,
    resolveShortcutKey,
    type ShortcutOverrides,
} from "../hotkeys/registry";
import { Badge, Button, Kbd, KbdChord, ModalDialog } from "./ui";

export function ShortcutsModal({
    open,
    onOpenChange,
    overrides,
    onUpdateOverrides,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    overrides: ShortcutOverrides;
    onUpdateOverrides: (next: ShortcutOverrides) => void;
}) {
    const [recordingId, setRecordingId] = useState<string | null>(null);
    const conflicts = detectShortcutConflicts(overrides);

    const recorder = useHotkeyRecorder({
        onRecord: (hotkey) => {
            if (!recordingId) return;
            onUpdateOverrides({
                ...overrides,
                [recordingId]: hotkey as Hotkey,
            });
            setRecordingId(null);
        },
        onCancel: () => setRecordingId(null),
    });

    const startRecording = (id: string) => {
        setRecordingId(id);
        recorder.startRecording();
    };

    const scopes: Array<{ id: "global" | "workspace" | "navigation" | "reader"; label: string }> = [
        { id: "global", label: "Global" },
        { id: "workspace", label: "Workspace" },
        { id: "navigation", label: "Navigation" },
        { id: "reader", label: "RSS Reader" },
    ];

    return (
        <ModalDialog
            open={open}
            size="lg"
            onOpenChange={(next) => {
                if (!next) {
                    recorder.cancelRecording();
                    setRecordingId(null);
                }
                onOpenChange(next);
            }}
            title="Keyboard Shortcuts"
            description="Powered by TanStack Hotkeys. Click any binding to record a custom shortcut; typing in inputs automatically pauses single-key bindings."
            footer={
                <div className="flex w-full items-center justify-between gap-2">
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
                        <Keyboard className="h-3.5 w-3.5 shrink-0" />
                        <span>Press</span>
                        <Kbd size="xs">Esc</Kbd>
                        <span>while recording to cancel</span>
                    </span>
                    <div className="flex items-center gap-2">
                        {Object.keys(overrides).length > 0 && (
                            <Button size="sm" variant="ghost" onClick={() => onUpdateOverrides({})}>
                                <RotateCcw className="h-3.5 w-3.5" /> Reset Defaults
                            </Button>
                        )}
                        <Button size="sm" variant="primary" onClick={() => onOpenChange(false)}>
                            Done
                        </Button>
                    </div>
                </div>
            }
        >
            <div className="space-y-4">
                {conflicts.length > 0 && (
                    <div className="flex items-start gap-2 rounded-[var(--radius-sm)] bg-[var(--status-warn-bg)] px-3 py-2 text-xs text-[var(--status-warn)]">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>
                            Shortcut conflict detected for{" "}
                            {conflicts.map((c) => `${c.hotkey} (${c.ids.join(", ")})`).join("; ")}.
                        </div>
                    </div>
                )}

                <div className="space-y-4">
                    {scopes.map((scope) => {
                        const items = SHORTCUT_DEFINITIONS.filter((d) => d.scope === scope.id);
                        return (
                            <div key={scope.id}>
                                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    {scope.label}
                                </div>
                                <div className="divide-y divide-[var(--border-subtle)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                                    {items.map((def) => {
                                        const activeKey = resolveShortcutKey(def.id, overrides);
                                        const isRecording = recordingId === def.id && recorder.isRecording;
                                        const isCustom = Boolean(overrides[def.id]);
                                        return (
                                            <div
                                                key={def.id}
                                                className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                                            >
                                                <div className="min-w-0">
                                                    <div className="font-medium text-[var(--text-primary)]">
                                                        {def.label}
                                                    </div>
                                                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                                                        {def.description}
                                                    </div>
                                                </div>
                                                <div className="flex shrink-0 items-center gap-1.5">
                                                    {isCustom && <Badge tone="accent">Custom</Badge>}
                                                    <button
                                                        type="button"
                                                        onClick={() => startRecording(def.id)}
                                                        title="Click to record custom shortcut"
                                                        className={`inline-flex min-h-[30px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border px-2 py-1 transition-colors ${
                                                            isRecording
                                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 hover:border-[var(--accent)]"
                                                        }`}
                                                    >
                                                        {isRecording ? (
                                                            <span className="px-1 text-[11px] font-medium whitespace-nowrap">
                                                                Press keys…
                                                            </span>
                                                        ) : (
                                                            <KbdChord
                                                                keys={formatShortcutParts(activeKey)}
                                                                size="sm"
                                                            />
                                                        )}
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </ModalDialog>
    );
}
