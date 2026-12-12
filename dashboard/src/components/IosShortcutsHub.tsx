import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Check,
    Copy,
    KeyRound,
    Lightbulb,
    Mic,
    Play,
    RotateCcw,
    Smartphone,
    Sparkles,
    Vibrate,
    Video,
    Zap,
} from "lucide-react";
import { api, sentinelQueries, type CreatedToken } from "../api/client";
import {
    ALL_DOCK_CANDIDATES,
    DEFAULT_DOCK_PATHS,
    updateMobilePrefs,
    useMobilePrefs,
} from "../pwa/mobilePreferences";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button, HapticTapButton, IosSwitch, Section } from "./ui";

function copyToClipboard(label: string, text: string) {
    hapticTap("light");
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(
            () => toast.ok(`Copied ${label}`),
            () => toast.err("Could not copy to clipboard"),
        );
    }
}

export function IosShortcutsHub() {
    const qc = useQueryClient();
    const prefs = useMobilePrefs();
    const [mintedToken, setMintedToken] = useState<CreatedToken | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    // Interactive shortcut configurator state
    const [askPromptTest, setAskPromptTest] = useState("What is the temperature in the house?");
    const [askTestResult, setAskTestResult] = useState<string | null>(null);
    const [selectedActionKind, setSelectedActionKind] = useState<
        "all_lights_off" | "run_scene" | "toggle_resource"
    >("all_lights_off");
    const [selectedSceneId, setSelectedSceneId] = useState("");
    const [selectedResourceId, setSelectedResourceId] = useState("");

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: scenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: api.listUnifiedScenes,
        staleTime: 30_000,
    });

    const cameras = useMemo(
        () => resources.filter((r) => r.kind === "camera" || r.kind === "doorbell"),
        [resources],
    );
    const toggleableDevices = useMemo(
        () => resources.filter((r) => r.kind === "light" || r.kind === "switch" || r.kind === "appliance"),
        [resources],
    );

    const origin =
        typeof window !== "undefined" ? window.location.origin : "https://your-sentinel.example.com";
    const bearerValue = mintedToken?.plaintext_token
        ? `Bearer ${mintedToken.plaintext_token}`
        : "Bearer YOUR_SENTINEL_TOKEN";

    const persistPrefs = (patch: Parameters<typeof updateMobilePrefs>[0]) => {
        const next = updateMobilePrefs(patch);
        void api
            .putPreference("mobile_experience", next as unknown as Record<string, unknown>)
            .catch(() => {});
    };

    const mintTokenMut = useMutation({
        mutationFn: () =>
            api.createToken({
                name: `iPhone Shortcuts (${new Date().toLocaleDateString()})`,
                agent_type: "ios_shortcut",
                scopes: ["observe", "control", "security"],
                expires_in_days: null,
            }),
        onSuccess: (created) => {
            hapticTap("success");
            setMintedToken(created);
            void qc.invalidateQueries({ queryKey: ["tokens"] });
            toast.ok("Created scoped iPhone Shortcuts token—ready to copy into Apple Shortcuts!");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not mint token");
        },
    });

    const testAskMut = useMutation({
        mutationFn: () => api.shortcutAsk({ prompt: askPromptTest.trim() || "House status" }),
        onSuccess: (res) => {
            hapticTap("success");
            setAskTestResult(res.spoken_reply || res.reply);
            toast.ok("Shortcut endpoint responded cleanly!");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Shortcut test failed");
        },
    });

    const testActionMut = useMutation({
        mutationFn: () => {
            if (selectedActionKind === "run_scene") {
                const sid = selectedSceneId || scenes[0]?.id || "";
                return api.shortcutAction({ action: "run_scene", scene_id: sid });
            }
            if (selectedActionKind === "toggle_resource") {
                const rid = selectedResourceId || toggleableDevices[0]?.id || "";
                return api.shortcutAction({ action: "toggle_resource", resource_id: rid });
            }
            return api.shortcutAction({ action: "all_lights_off" });
        },
        onSuccess: (res) => {
            hapticTap("success");
            toast.ok(res.summary);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Quick action test failed");
        },
    });

    const markCopy = (key: string, label: string, text: string) => {
        copyToClipboard(label, text);
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    };

    const effectiveSceneId = selectedSceneId || scenes[0]?.id || "SCENE_ID";
    const effectiveResourceId = selectedResourceId || toggleableDevices[0]?.id || "RESOURCE_ID";

    const actionPayloadJson = useMemo(() => {
        if (selectedActionKind === "run_scene") {
            return JSON.stringify({ action: "run_scene", scene_id: effectiveSceneId }, null, 2);
        }
        if (selectedActionKind === "toggle_resource") {
            return JSON.stringify({ action: "toggle_resource", resource_id: effectiveResourceId }, null, 2);
        }
        return JSON.stringify({ action: "all_lights_off", include_exterior: false }, null, 2);
    }, [effectiveResourceId, effectiveSceneId, selectedActionKind]);

    const toggleDockTab = (path: string) => {
        hapticTap("light");
        const current = [...prefs.dockPaths];
        const exists = current.includes(path);
        let next: string[];
        if (exists) {
            if (current.length <= 2) return;
            next = current.filter((p) => p !== path);
            const fallback = ALL_DOCK_CANDIDATES.find((c) => !next.includes(c.path) && c.path !== path);
            if (fallback && next.length < 4) next.push(fallback.path);
        } else {
            next = [...current.slice(0, 3), path];
        }
        persistPrefs({ dockPaths: next });
    };

    return (
        <div className="space-y-5">
            {/* 1. Native Mobile Feel Controls */}
            <Section
                title="Mobile PWA Feel & Gestures"
                subtitle="Tune real iPhone Taptic Engine feedback (requires iOS Settings → Sounds & Haptics → System Haptics ON), gestures, spoken voice replies, and your pinned bottom bar."
                actions={
                    <HapticTapButton
                        hapticStyle="success"
                        onClick={() => {
                            toast.info("Fired native iPhone switch Taptic click");
                        }}
                        className="sentinel-btn inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] active:scale-95"
                    >
                        <Vibrate className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Test Haptic</span>
                    </HapticTapButton>
                }
            >
                <div className="grid gap-2.5 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
                        <div>
                            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                iPhone Taptic Haptics
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                Native tactile feedback on switches, sliders, dock &amp; approvals
                            </div>
                        </div>
                        <IosSwitch
                            size="sm"
                            checked={prefs.hapticsEnabled}
                            ariaLabel="Toggle mobile haptics"
                            onChange={(v) => persistPrefs({ hapticsEnabled: v })}
                        />
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
                        <div>
                            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                Pull-to-Refresh Sync
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                Pull down from the top of any screen to live-sync devices
                            </div>
                        </div>
                        <IosSwitch
                            size="sm"
                            checked={prefs.pullToRefreshEnabled}
                            ariaLabel="Toggle pull to refresh"
                            onChange={(v) => persistPrefs({ pullToRefreshEnabled: v })}
                        />
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
                        <div>
                            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                Left-Edge Swipe Back
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                Swipe from the left edge of the screen to go back one-handed
                            </div>
                        </div>
                        <IosSwitch
                            size="sm"
                            checked={prefs.edgeSwipeBackEnabled}
                            ariaLabel="Toggle edge swipe back"
                            onChange={(v) => persistPrefs({ edgeSwipeBackEnabled: v })}
                        />
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
                        <div>
                            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                Spoken AI Voice Readback
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                Speak short Sentinel AI confirmations aloud automatically
                            </div>
                        </div>
                        <IosSwitch
                            size="sm"
                            checked={prefs.voiceReadbackEnabled}
                            ariaLabel="Toggle spoken AI voice replies"
                            onChange={(v) => persistPrefs({ voiceReadbackEnabled: v })}
                        />
                    </div>
                </div>

                {/* Pinned Mobile Bottom Dock Picker */}
                <div className="mt-4 space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                Mobile Bottom Bar (4 Pinned Tabs)
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                Tip: Tap an active tab to scroll to top; long-press any tab for Quick Actions.
                            </div>
                        </div>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                                hapticTap("medium");
                                persistPrefs({ dockPaths: [...DEFAULT_DOCK_PATHS] });
                                toast.ok("Bottom bar reset to defaults");
                            }}
                        >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Reset
                        </Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {ALL_DOCK_CANDIDATES.map((cand) => {
                            const active = prefs.dockPaths.includes(cand.path);
                            return (
                                <button
                                    key={cand.path}
                                    type="button"
                                    onClick={() => toggleDockTab(cand.path)}
                                    className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition active:scale-95 ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <span>{cand.label}</span>
                                    {active && <Check className="h-3 w-3" />}
                                </button>
                            );
                        })}
                    </div>
                </div>
            </Section>

            {/* 2. Siri, Action Button & iOS Control Center Hub */}
            <Section
                title="iPhone Action Button, Siri & Control Center"
                subtitle="Connect Apple Shortcuts directly to Sentinel—trigger AI commands, scenes, lights, or cameras without a native iOS app."
                actions={
                    <Button
                        size="sm"
                        variant="primary"
                        disabled={mintTokenMut.isPending}
                        onClick={() => mintTokenMut.mutate()}
                    >
                        <KeyRound className="h-3.5 w-3.5" />
                        {mintedToken ? "Mint New Token" : "Generate Shortcuts Token"}
                    </Button>
                }
            >
                {mintedToken && (
                    <div className="mb-4 rounded-2xl border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--status-ok)]">
                                <KeyRound className="h-4 w-4" />
                                <span>Token minted &amp; auto-filled in all recipes below (shown once!)</span>
                            </div>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                    markCopy(
                                        "tok",
                                        "Bearer Authorization header",
                                        `Bearer ${mintedToken.plaintext_token}`,
                                    )
                                }
                            >
                                {copiedKey === "tok" ? (
                                    <Check className="h-3.5 w-3.5" />
                                ) : (
                                    <Copy className="h-3.5 w-3.5" />
                                )}
                                Copy Header Value
                            </Button>
                        </div>
                        <code className="mt-2 block break-all rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] px-3 py-2 font-mono text-[11px] text-[var(--status-ok)]">
                            {mintedToken.plaintext_token}
                        </code>
                    </div>
                )}

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {/* Recipe A: Action Button / Siri Ask Sentinel */}
                    <div className="flex min-w-0 flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-4">
                        <div className="min-w-0 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <Mic className="h-4.5 w-4.5" />
                                    </span>
                                    <div className="min-w-0">
                                        <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            Action Button → “Ask Sentinel”
                                        </div>
                                        <div className="text-[11.5px] text-[var(--text-muted)]">
                                            Dictate to Siri · Sentinel executes &amp; replies aloud
                                        </div>
                                    </div>
                                </div>
                                <Badge tone="accent">3 Actions</Badge>
                            </div>

                            <ol className="space-y-1.5 rounded-xl bg-[var(--bg-surface)]/75 p-3 text-[12px] text-[var(--text-secondary)]">
                                <li>
                                    <strong className="text-[var(--text-primary)]">1.</strong> Add{" "}
                                    <span className="font-mono text-[var(--accent)]">Dictate Text</span> (Stop
                                    listening: After Pause).
                                </li>
                                <li>
                                    <strong className="text-[var(--text-primary)]">2.</strong> Add{" "}
                                    <span className="font-mono text-[var(--accent)]">
                                        Get Contents of URL
                                    </span>{" "}
                                    → <span className="font-mono">POST</span>, JSON body with key{" "}
                                    <span className="font-mono">prompt</span> = Dictated Text, Header{" "}
                                    <span className="font-mono">Authorization</span>.
                                </li>
                                <li>
                                    <strong className="text-[var(--text-primary)]">3.</strong> Add{" "}
                                    <span className="font-mono text-[var(--accent)]">
                                        Get Dictionary Value
                                    </span>{" "}
                                    for <span className="font-mono">spoken_reply</span> →{" "}
                                    <span className="font-mono text-[var(--accent)]">Speak Text</span>!
                                </li>
                            </ol>

                            <div className="space-y-1.5 font-mono text-[11px]">
                                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                                    <span className="truncate text-[var(--text-primary)]">
                                        POST {origin}/api/v1/shortcuts/ask
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            markCopy(
                                                "ask-url",
                                                "Ask Sentinel URL",
                                                `${origin}/api/v1/shortcuts/ask`,
                                            )
                                        }
                                        className="shrink-0 cursor-pointer text-[var(--accent)]"
                                    >
                                        {copiedKey === "ask-url" ? "Copied" : "Copy URL"}
                                    </button>
                                </div>
                                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                                    <span className="truncate text-[var(--text-secondary)]">
                                        Authorization: {bearerValue}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            markCopy("ask-hdr", "Authorization header", bearerValue)
                                        }
                                        className="shrink-0 cursor-pointer text-[var(--accent)]"
                                    >
                                        {copiedKey === "ask-hdr" ? "Copied" : "Copy"}
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-3">
                            <div className="flex gap-2">
                                <input
                                    type="text"
                                    value={askPromptTest}
                                    onChange={(e) => setAskPromptTest(e.target.value)}
                                    placeholder="Test prompt…"
                                    className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={testAskMut.isPending}
                                    onClick={() => testAskMut.mutate()}
                                >
                                    <Play className="h-3.5 w-3.5" />
                                    Test
                                </Button>
                            </div>
                            {askTestResult && (
                                <div className="rounded-xl bg-[var(--accent-soft)]/50 px-3 py-2 text-[12px] text-[var(--text-primary)]">
                                    <span className="font-semibold text-[var(--accent)]">Siri speaks:</span>{" "}
                                    {askTestResult}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Recipe B: iOS Control Center / Lock Screen 1-Tap Controls */}
                    <div className="flex min-w-0 flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-4">
                        <div className="min-w-0 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--status-warn-bg)] text-[var(--status-warn)]">
                                        <Zap className="h-4.5 w-4.5" />
                                    </span>
                                    <div className="min-w-0">
                                        <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            Control Center &amp; Lock Screen Toggles
                                        </div>
                                        <div className="text-[11.5px] text-[var(--text-muted)]">
                                            Zero-latency instant actions (no AI wait)
                                        </div>
                                    </div>
                                </div>
                                <Badge tone="ok">Instant</Badge>
                            </div>

                            <div className="grid grid-cols-3 gap-1.5">
                                {(
                                    [
                                        { id: "all_lights_off", label: "Lights Off", icon: Lightbulb },
                                        { id: "run_scene", label: "Scene", icon: Sparkles },
                                        { id: "toggle_resource", label: "Toggle Device", icon: Smartphone },
                                    ] as const
                                ).map((opt) => {
                                    const Icon = opt.icon;
                                    const active = selectedActionKind === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setSelectedActionKind(opt.id);
                                            }}
                                            className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-2 text-[11.5px] font-semibold transition ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                            }`}
                                        >
                                            <Icon className="h-3.5 w-3.5 shrink-0" />
                                            <span className="truncate">{opt.label}</span>
                                        </button>
                                    );
                                })}
                            </div>

                            {selectedActionKind === "run_scene" && (
                                <select
                                    value={effectiveSceneId}
                                    onChange={(e) => setSelectedSceneId(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                                >
                                    {scenes.length === 0 ? (
                                        <option value="SCENE_ID">No unified scenes created yet</option>
                                    ) : (
                                        scenes.map((s) => (
                                            <option key={s.id} value={s.id}>
                                                {s.name} ({s.actions.length} actions)
                                            </option>
                                        ))
                                    )}
                                </select>
                            )}

                            {selectedActionKind === "toggle_resource" && (
                                <select
                                    value={effectiveResourceId}
                                    onChange={(e) => setSelectedResourceId(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                                >
                                    {toggleableDevices.length === 0 ? (
                                        <option value="RESOURCE_ID">No toggleable devices found</option>
                                    ) : (
                                        toggleableDevices.map((d) => (
                                            <option key={d.id} value={d.id}>
                                                {d.name} ({d.kind})
                                            </option>
                                        ))
                                    )}
                                </select>
                            )}

                            <div className="space-y-1.5 font-mono text-[11px]">
                                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                                    <span className="truncate text-[var(--text-primary)]">
                                        POST {origin}/api/v1/shortcuts/action
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            markCopy(
                                                "act-url",
                                                "Action URL",
                                                `${origin}/api/v1/shortcuts/action`,
                                            )
                                        }
                                        className="shrink-0 cursor-pointer text-[var(--accent)]"
                                    >
                                        {copiedKey === "act-url" ? "Copied" : "Copy URL"}
                                    </button>
                                </div>
                                <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] p-2.5 text-[11px] text-[var(--text-secondary)]">
                                    {actionPayloadJson}
                                </pre>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-3">
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => markCopy("act-json", "JSON payload", actionPayloadJson)}
                            >
                                {copiedKey === "act-json" ? (
                                    <Check className="h-3.5 w-3.5" />
                                ) : (
                                    <Copy className="h-3.5 w-3.5" />
                                )}
                                Copy JSON Body
                            </Button>
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={testActionMut.isPending}
                                onClick={() => testActionMut.mutate()}
                            >
                                <Play className="h-3.5 w-3.5" />
                                Run Live Test
                            </Button>
                        </div>
                    </div>
                </div>

                {/* Recipe C: Direct Camera Deep-Links for Lock Screen / NFC Tags */}
                {cameras.length > 0 && (
                    <div className="mt-4 space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3.5">
                        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                            <Video className="h-4 w-4 text-[var(--status-ok)]" />
                            <span>Instant Camera Deep-Links (Lock Screen / NFC Tag / Open URL Shortcut)</span>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {cameras.map((cam) => {
                                const url = `${origin}/security?camera=${encodeURIComponent(cam.id)}&mode=live`;
                                const cKey = `cam-${cam.id}`;
                                return (
                                    <button
                                        key={cam.id}
                                        type="button"
                                        onClick={() => markCopy(cKey, `${cam.name} live link`, url)}
                                        className="flex min-w-0 w-full items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition hover:border-[var(--accent)]/60 active:scale-[0.99]"
                                    >
                                        <span className="min-w-0">
                                            <span className="block truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                {cam.name}
                                            </span>
                                            <span className="block truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                /security?camera={cam.id.slice(0, 8)}…&amp;mode=live
                                            </span>
                                        </span>
                                        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--accent)]">
                                            {copiedKey === cKey ? (
                                                <>
                                                    <Check className="h-3 w-3" /> Copied
                                                </>
                                            ) : (
                                                <>
                                                    <Copy className="h-3 w-3" /> Copy
                                                </>
                                            )}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}
            </Section>
        </div>
    );
}
