import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
    BookOpen,
    Check,
    Copy,
    GitBranch,
    MoreHorizontal,
    Pin,
    RotateCcw,
    Sparkles,
    Volume2,
    VolumeX,
} from "lucide-react";
import type { AiToolTrace } from "../api/client";
import { aiKnowledgeApi } from "../api/aiKnowledgeApi";
import { toast } from "../store/toastStore";
import { HapticTapButton } from "./ui";

export const AssistantMessageActionBar = memo(function AssistantMessageActionBar({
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
    const [menuOpen, setMenuOpen] = useState(false);
    const [alignMenuRight, setAlignMenuRight] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const moreWrapRef = useRef<HTMLDivElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);

    const hasOverflowActions = Boolean(onTogglePin || onFork || onSaveToRunbook);

    const closeMenu = useCallback((restoreFocus = false) => {
        setMenuOpen(false);
        if (restoreFocus) {
            window.requestAnimationFrame(() => {
                moreWrapRef.current?.querySelector<HTMLElement>('[data-testid="msg-action-more"]')?.focus();
            });
        }
    }, []);

    useEffect(() => {
        if (!menuOpen) return;
        const onPointerDown = (e: PointerEvent) => {
            if (!moreWrapRef.current?.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                closeMenu(true);
            }
        };
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [closeMenu, menuOpen]);

    const toggleOverflowMenu = () => {
        if (menuOpen) {
            closeMenu(false);
            return;
        }
        if (typeof window !== "undefined" && moreWrapRef.current) {
            const rect = moreWrapRef.current.getBoundingClientRect();
            setAlignMenuRight(rect.left + 196 > window.innerWidth - 12);
        }
        setMenuOpen(true);
    };

    const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const items = Array.from(
            menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
        );
        if (items.length === 0) return;
        const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") {
            e.preventDefault();
            items[(currentIdx + 1) % items.length]?.focus();
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            items[(currentIdx - 1 + items.length) % items.length]?.focus();
        } else if (e.key === "Home") {
            e.preventDefault();
            items[0]?.focus();
        } else if (e.key === "End") {
            e.preventDefault();
            items[items.length - 1]?.focus();
        }
    };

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
        <div
            role="toolbar"
            aria-label="Message actions"
            className="flex min-w-0 max-w-full flex-wrap items-center gap-0.5 pt-1 text-[11px] text-[var(--text-muted)]/85"
        >
            <HapticTapButton
                scrollSafe
                hapticStyle="light"
                onClick={handleCopy}
                title={copied ? "Copied" : "Copy response"}
                ariaLabel={copied ? "Copied" : "Copy response"}
                dataTestId="msg-action-copy"
                className="inline-flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
            >
                {copied ? (
                    <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" aria-hidden="true" />
                ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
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
                    dataTestId="msg-action-retry"
                    className="inline-flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Retry</span>
                </HapticTapButton>
            )}

            {typeof window !== "undefined" && (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={() => void handleSpeak()}
                    title={speaking ? "Stop reading" : "Read aloud"}
                    ariaLabel={speaking ? "Stop reading" : "Read aloud"}
                    dataTestId="msg-action-read"
                    className="inline-flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                >
                    {speaking ? (
                        <VolumeX className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                    ) : (
                        <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span className="hidden sm:inline">{speaking ? "Stop" : "Read"}</span>
                </HapticTapButton>
            )}

            {hasOverflowActions && (
                <div ref={moreWrapRef} className="relative inline-flex">
                    <HapticTapButton
                        scrollSafe
                        hapticStyle="light"
                        onClick={toggleOverflowMenu}
                        title="More message actions"
                        ariaLabel="More message actions"
                        ariaHaspopup="menu"
                        ariaExpanded={menuOpen}
                        dataTestId="msg-action-more"
                        className={`inline-flex h-8 min-w-8 cursor-pointer items-center justify-center rounded-lg px-2 transition active:scale-95 ${
                            menuOpen || pinned
                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    </HapticTapButton>

                    {menuOpen && (
                        <div
                            ref={menuRef}
                            role="menu"
                            aria-label="More message actions"
                            onKeyDown={handleMenuKeyDown}
                            className={`sentinel-elevated-panel sentinel-popover-in absolute bottom-full z-40 mb-1.5 w-48 max-w-[calc(100vw-2rem)] space-y-0.5 rounded-xl border border-[var(--border-subtle)] p-1 shadow-xl ${
                                alignMenuRight ? "right-0" : "left-0"
                            }`}
                        >
                            {onTogglePin && (
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        closeMenu(false);
                                        onTogglePin();
                                    }}
                                    className={`flex min-h-[36px] w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium transition hover:bg-[var(--bg-hover)] ${
                                        pinned ? "text-[var(--accent)]" : "text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Pin
                                        className={`h-3.5 w-3.5 shrink-0 ${pinned ? "fill-current" : ""}`}
                                        aria-hidden="true"
                                    />
                                    <span>{pinned ? "Unpin" : "Pin"}</span>
                                </button>
                            )}
                            {onFork && (
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        closeMenu(false);
                                        onFork();
                                    }}
                                    className="flex min-h-[36px] w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                                >
                                    <GitBranch
                                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                                        aria-hidden="true"
                                    />
                                    <span>Fork</span>
                                </button>
                            )}
                            {onSaveToRunbook && (
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        closeMenu(false);
                                        onSaveToRunbook();
                                    }}
                                    className="flex min-h-[36px] w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                                >
                                    <BookOpen
                                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                                        aria-hidden="true"
                                    />
                                    <span>Save to Runbook</span>
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
});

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

export const FollowUpSuggestionPills = memo(function FollowUpSuggestionPills({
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
});
