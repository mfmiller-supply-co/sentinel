import { useRef, useState } from "react";
import { BookOpen, Check, Copy, GitBranch, Pin, RotateCcw, Sparkles, Volume2, VolumeX } from "lucide-react";
import type { AiToolTrace } from "../api/client";
import { aiKnowledgeApi } from "../api/aiKnowledgeApi";
import { toast } from "../store/toastStore";
import { HapticTapButton } from "./ui";

export function AssistantMessageActionBar({
    content,
    pinned,
    onTogglePin,
    onFork,
    onRegenerate,
    onSaveToRunbook,
}: {
    content: string;
    pinned?: boolean;
    onTogglePin?: () => void;
    onFork?: () => void;
    onRegenerate?: () => void;
    onSaveToRunbook?: () => void;
}) {
    const [copied, setCopied] = useState(false);
    const [speaking, setSpeaking] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const handleCopy = () => {
        if (typeof navigator === "undefined" || !navigator.clipboard) return;
        void navigator.clipboard.writeText(content).then(() => {
            setCopied(true);
            toast.ok("Copied response Markdown");
            window.setTimeout(() => setCopied(false), 1600);
        });
    };

    const handleSpeak = async () => {
        if (typeof window === "undefined") return;
        if (speaking) {
            if (audioRef.current) {
                audioRef.current.pause();
                audioRef.current = null;
            }
            if ("speechSynthesis" in window) {
                window.speechSynthesis.cancel();
            }
            setSpeaking(false);
            return;
        }
        setSpeaking(true);
        // Try server-side neural TTS first; fall back cleanly to browser speechSynthesis
        const blob = await aiKnowledgeApi.synthesizeSpeechBlob(content);
        if (blob) {
            const url = URL.createObjectURL(blob);
            const audio = new Audio(url);
            audioRef.current = audio;
            audio.onended = () => {
                URL.revokeObjectURL(url);
                audioRef.current = null;
                setSpeaking(false);
            };
            audio.onerror = () => {
                URL.revokeObjectURL(url);
                audioRef.current = null;
                setSpeaking(false);
            };
            try {
                await audio.play();
                return;
            } catch {
                URL.revokeObjectURL(url);
                audioRef.current = null;
            }
        }
        if (!("speechSynthesis" in window)) {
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
        if (!plain) {
            setSpeaking(false);
            return;
        }
        const utter = new SpeechSynthesisUtterance(plain);
        utter.rate = 1.04;
        utter.onend = () => setSpeaking(false);
        utter.onerror = () => setSpeaking(false);
        window.speechSynthesis.speak(utter);
    };

    return (
        <div className="flex items-center gap-0.5 pt-1 text-[11px] text-[var(--text-muted)]/85">
            <HapticTapButton
                scrollSafe
                hapticStyle="light"
                onClick={handleCopy}
                title={copied ? "Copied" : "Copy response"}
                ariaLabel={copied ? "Copied" : "Copy response"}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
            >
                {copied ? (
                    <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                ) : (
                    <Copy className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
            </HapticTapButton>

            {onRegenerate && (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={onRegenerate}
                    title="Retry response"
                    ariaLabel="Retry response"
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Retry</span>
                </HapticTapButton>
            )}

            {onTogglePin && (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={onTogglePin}
                    title={pinned ? "Unpin message" : "Pin message"}
                    ariaLabel={pinned ? "Unpin message" : "Pin message"}
                    className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] active:scale-95 ${
                        pinned ? "text-[var(--accent)]" : "hover:text-[var(--text-primary)]"
                    }`}
                >
                    <Pin className={`h-3.5 w-3.5 ${pinned ? "fill-current" : ""}`} />
                    <span className="hidden sm:inline">{pinned ? "Pinned" : "Pin"}</span>
                </HapticTapButton>
            )}

            {onFork && (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={onFork}
                    title="Fork chat from this message"
                    ariaLabel="Fork chat from this message"
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                >
                    <GitBranch className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Fork</span>
                </HapticTapButton>
            )}

            {onSaveToRunbook && (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={onSaveToRunbook}
                    title="Sync findings to Runbook"
                    ariaLabel="Sync findings to Runbook"
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] active:scale-95"
                >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Runbook</span>
                </HapticTapButton>
            )}

            {typeof window !== "undefined" && (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={() => void handleSpeak()}
                    title={speaking ? "Stop reading" : "Read aloud"}
                    ariaLabel={speaking ? "Stop reading" : "Read aloud"}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                >
                    {speaking ? (
                        <VolumeX className="h-3.5 w-3.5 text-[var(--accent)]" />
                    ) : (
                        <Volume2 className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden sm:inline">{speaking ? "Stop" : "Read"}</span>
                </HapticTapButton>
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

    if (tools.has("diagnose_infrastructure")) {
        return [
            {
                label: "Inspect error logs",
                prompt: "Query centralized Loki error logs over the last 60 minutes and break down the top errors by host and unit.",
            },
            {
                label: "Audit Runbook drift",
                prompt: "Compare our live infrastructure findings against the Runbook and propose updates for anything outdated.",
            },
        ];
    }
    if (tools.has("query_infra_logs")) {
        return [
            {
                label: "Run 5-layer infra diagnosis",
                prompt: "Run diagnose_infrastructure across Uptime, Telemetry, Loki, UniFi, and Proxmox to correlate any active issues.",
            },
            {
                label: "Check Uptime monitors",
                prompt: "Check all native Uptime monitors and TLS expiry days.",
            },
        ];
    }
    if (tools.has("proxmox_cluster_status") || tools.has("control_proxmox_workload")) {
        return [
            {
                label: "Check host telemetry",
                prompt: "Pull live Prometheus Telemetry across compute hosts, disk usage, and UPS power.",
            },
            {
                label: "Run 5-layer infra diagnosis",
                prompt: "Run diagnose_infrastructure to verify all 5 infrastructure layers are healthy.",
            },
        ];
    }
    if (tools.has("get_uptime_status") || tools.has("test_uptime_monitor")) {
        return [
            {
                label: "Inspect error logs",
                prompt: "Check centralized Loki logs for any recent errors or warnings in the last 60 minutes.",
            },
            {
                label: "Run 5-layer infra diagnosis",
                prompt: "Run diagnose_infrastructure for a full scored infrastructure health check.",
            },
        ];
    }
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
        <div className="sentinel-msg-enter flex flex-wrap items-center gap-1.5 pt-1">
            {items.map((item) => (
                <HapticTapButton
                    key={item.label}
                    scrollSafe
                    hapticStyle="light"
                    onClick={() => onSelect(item.prompt)}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)] active:scale-95"
                >
                    <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                    <span>{item.label}</span>
                </HapticTapButton>
            ))}
        </div>
    );
}
