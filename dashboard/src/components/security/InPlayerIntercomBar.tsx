import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Mic, Send, Square, Volume2 } from "lucide-react";
import { api } from "../../api/client";
import { toast } from "../../store/toastStore";
import { QUICK_INTERCOM_PHRASES } from "./securityHelpers";

export function InPlayerIntercomBar({ cameraId, cameraName }: { cameraId: string; cameraName: string }) {
    const qc = useQueryClient();
    const [text, setText] = useState("");
    const [recording, setRecording] = useState(false);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const chunksRef = useRef<Blob[]>([]);

    const canRecordMic =
        typeof window !== "undefined" &&
        window.isSecureContext &&
        typeof navigator !== "undefined" &&
        Boolean(navigator.mediaDevices?.getUserMedia) &&
        typeof MediaRecorder !== "undefined";

    const speakMut = useMutation({
        mutationFn: (input: Record<string, unknown>) =>
            api.executeCommand({
                command_name: "camera.speak",
                resource_id: cameraId,
                input,
            }),
        onSuccess: () => {
            setText("");
            toast.ok(`Spoke on ${cameraName}`);
            void qc.invalidateQueries({ queryKey: ["events"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not play voice");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = text.trim();
        if (!trimmed) return;
        speakMut.mutate({ text: trimmed });
    };

    const toggleMic = async () => {
        if (recording) {
            recorderRef.current?.stop();
            setRecording(false);
            return;
        }
        if (!canRecordMic) {
            toast.info("Live mic needs HTTPS — tap any quick reply or type to speak out loud.");
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
                ? "audio/webm;codecs=opus"
                : MediaRecorder.isTypeSupported("audio/mp4")
                  ? "audio/mp4"
                  : "";
            const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
            chunksRef.current = [];
            recorder.ondataavailable = (ev) => {
                if (ev.data.size > 0) chunksRef.current.push(ev.data);
            };
            recorder.onstop = () => {
                for (const track of stream.getTracks()) track.stop();
                const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
                const reader = new FileReader();
                reader.onloadend = () => {
                    const result = typeof reader.result === "string" ? reader.result : "";
                    const comma = result.indexOf(",");
                    const b64 = comma >= 0 ? result.slice(comma + 1) : result;
                    if (b64.length > 0) {
                        speakMut.mutate({
                            audio_base64: b64,
                            audio_mime: blob.type || "audio/webm",
                        });
                    }
                };
                reader.readAsDataURL(blob);
            };
            recorderRef.current = recorder;
            recorder.start();
            setRecording(true);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Microphone permission denied");
        }
    };

    return (
        <div className="shrink-0 space-y-2 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/95 px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xl sm:px-5 sm:py-3">
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                {QUICK_INTERCOM_PHRASES.map((p) => (
                    <button
                        key={p.label}
                        type="button"
                        disabled={speakMut.isPending}
                        onClick={() => speakMut.mutate({ text: p.text })}
                        className="inline-flex min-h-[32px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95 disabled:opacity-45"
                    >
                        <Volume2 className="h-3 w-3 text-[var(--accent)]" />
                        {p.label}
                    </button>
                ))}
            </div>
            <form onSubmit={handleSubmit} className="flex items-center gap-2">
                {canRecordMic && (
                    <button
                        type="button"
                        disabled={speakMut.isPending}
                        onClick={() => void toggleMic()}
                        aria-label={recording ? "Stop recording voice" : "Record voice clip"}
                        className={`flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border transition active:scale-95 ${
                            recording
                                ? "border-[var(--status-err)] bg-[var(--status-err)] text-[var(--accent-fg)]"
                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                        }`}
                    >
                        {recording ? (
                            <Square className="h-4 w-4 fill-current" />
                        ) : (
                            <Mic className="h-4 w-4 text-[var(--accent)]" />
                        )}
                    </button>
                )}
                <input
                    type="text"
                    maxLength={300}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={`Speak to ${cameraName}…`}
                    className="h-10 min-w-0 flex-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                    type="submit"
                    disabled={speakMut.isPending || !text.trim()}
                    aria-label="Speak message"
                    className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-95 disabled:opacity-40"
                >
                    <Send className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{speakMut.isPending ? "Speaking…" : "Speak"}</span>
                </button>
            </form>
        </div>
    );
}
