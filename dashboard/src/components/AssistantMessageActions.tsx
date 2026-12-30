import { useState } from "react";
import { BookOpen, Check, Copy, RotateCcw, Sparkles, Volume2, VolumeX } from "lucide-react";
import type { AiToolTrace } from "../api/client";
import { toast } from "../store/toastStore";

export function AssistantMessageActionBar({
    content,
    onRegenerate,
    onSaveToRunbook,
}: {
    content: string;
    onRegenerate?: () => void;
    onSaveToRunbook?: () => void;
}) {
    const [copied, setCopied] = useState(false);
    const [speaking, setSpeaking] = useState(false);

    const handleCopy = () => {
        if (typeof navigator === "undefined" || !navigator.clipboard) return;
        void navigator.clipboard.writeText(content).then(() => {
            setCopied(true);
            toast.ok("Copied response Markdown");
            window.setTimeout(() => setCopied(false), 1600);
        });
    };

    const handleSpeak = () => {
        if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
        if (speaking) {
            window.speechSynthesis.cancel();
            setSpeaking(false);
            return;
        }
        window.speechSynthesis.cancel();
        const plain = content
            .replace(/```[\s\S]*?```/g, "")
            .replace(/[#*_`[\]()]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 600);
        if (!plain) return;
        const utter = new SpeechSynthesisUtterance(plain);
        utter.rate = 1.04;
        utter.onend = () => setSpeaking(false);
        utter.onerror = () => setSpeaking(false);
        setSpeaking(true);
        window.speechSynthesis.speak(utter);
    };

    return (
        <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px] text-[var(--text-muted)]">
            <button
                type="button"
                onClick={handleCopy}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
                {copied ? (
                    <Check className="h-3 w-3 text-[var(--status-ok)]" />
                ) : (
                    <Copy className="h-3 w-3" />
                )}
                <span>{copied ? "Copied" : "Copy"}</span>
            </button>

            {onRegenerate && (
                <button
                    type="button"
                    onClick={onRegenerate}
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    <RotateCcw className="h-3 w-3" />
                    <span>Retry</span>
                </button>
            )}

            {onSaveToRunbook && (
                <button
                    type="button"
                    onClick={onSaveToRunbook}
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 transition hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                >
                    <BookOpen className="h-3 w-3" />
                    <span>Update Runbook</span>
                </button>
            )}

            {typeof window !== "undefined" && "speechSynthesis" in window && (
                <button
                    type="button"
                    onClick={handleSpeak}
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    {speaking ? (
                        <VolumeX className="h-3 w-3 text-[var(--accent)]" />
                    ) : (
                        <Volume2 className="h-3 w-3" />
                    )}
                    <span>{speaking ? "Stop" : "Read"}</span>
                </button>
            )}
        </div>
    );
}

/**
 * Generates contextual 1-tap follow-up pills based on the tools Sentinel just ran.
 */
export function buildContextualFollowUps(
    traces?: AiToolTrace[] | null,
): Array<{ label: string; prompt: string }> {
    if (!traces || traces.length === 0) return [];
    const tools = new Set(traces.map((t) => t.tool));

    if (tools.has("runbook_read") || tools.has("runbook_search") || tools.has("runbook_list")) {
        return [
            {
                label: "Cross-check vs live Telemetry",
                prompt: "Cross-check what we just read in the Runbook against live Prometheus Telemetry and network state. Flag anything outdated.",
            },
            {
                label: "Propose Runbook update",
                prompt: "If anything we just checked is outdated or missing, propose a clean Runbook update using runbook_upsert.",
            },
        ];
    }
    if (tools.has("telemetry_summary") || tools.has("get_homelab_pulse")) {
        return [
            {
                label: "Compare with Runbook",
                prompt: "Compare these live Telemetry & Homelab numbers against our Runbook and propose updates for any stale docs.",
            },
            {
                label: "Verify SQLite backup",
                prompt: "Run a Verified SQLite Backup Restore Drill to confirm backup integrity.",
            },
        ];
    }
    if (tools.has("search_camera_events") || tools.has("analyze_camera_live")) {
        return [
            {
                label: "Check known people & pets",
                prompt: "List my known Visual Memory people and pets and check if any cameras are degraded.",
            },
            {
                label: "Check security posture",
                prompt: "Audit my household security & firewall posture.",
            },
        ];
    }
    if (tools.has("get_network_status")) {
        return [
            {
                label: "Check live Telemetry",
                prompt: "Pull live Prometheus Telemetry for host CPU, WAN latency, and Wi-Fi 7 channel utilization.",
            },
            {
                label: "Sync Network Runbook",
                prompt: "Compare live UniFi network status against our Network & VLANs Runbook page and propose updates if outdated.",
            },
        ];
    }
    return [];
}

export function FollowUpSuggestionPills({
    traces,
    onSelect,
}: {
    traces?: AiToolTrace[] | null;
    onSelect: (prompt: string) => void;
}) {
    const items = buildContextualFollowUps(traces);
    if (items.length === 0) return null;

    return (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {items.map((item) => (
                <button
                    key={item.label}
                    type="button"
                    onClick={() => onSelect(item.prompt)}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)] active:scale-95"
                >
                    <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                    <span>{item.label}</span>
                </button>
            ))}
        </div>
    );
}
