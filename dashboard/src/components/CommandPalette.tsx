import { useCallback, useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
    ArrowRight,
    BookOpen,
    Box,
    Compass,
    ExternalLink,
    Globe,
    House,
    Lightbulb,
    Palette,
    Rss,
    Search,
    Settings2,
    Sparkles,
    Terminal,
    Thermometer,
    Workflow,
    X,
    Zap,
} from "lucide-react";
import { api, sentinelQueries } from "../api/client";
import { useSession } from "../auth/useSession";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { AppIcon } from "../icons/iconCatalog";
import { getVisibleNavItems } from "../navigation/registry";
import {
    BUILTIN_SCOPE_CHIPS,
    formatSearchUrl,
    matchShortcutChip,
    useSearchEngines,
    type SearchChip,
} from "../search/searchEngines";
import { useTheme } from "../theme/useTheme";
import { launchAppUrl } from "../widgets/registry";
import { Kbd } from "./ui";

export function fuzzyScore(query: string, target: string): number {
    const q = query.trim().toLowerCase();
    const t = target.toLowerCase();
    if (!q) return 1;
    if (t === q) return 100;
    if (t.startsWith(q)) return 85;
    const idx = t.indexOf(q);
    if (idx >= 0) return Math.max(40, 75 - idx);
    let qi = 0;
    let streak = 0;
    let score = 0;
    for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
        if (t[ti] === q[qi]) {
            qi += 1;
            streak += 1;
            score += 6 + streak * 3;
        } else {
            streak = 0;
        }
    }
    return qi === q.length ? score : 0;
}

interface PaletteAction {
    id: string;
    group: string;
    title: string;
    subtitle?: string;
    badge?: string;
    score: number;
    icon: ReactNode;
    onSelect: () => void;
}

export function CommandPalette({
    open,
    onOpenChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [query, setQuery] = useState("");
    const [activeChip, setActiveChip] = useState<SearchChip | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const popupNodeRef = useRef<HTMLElement | null>(null);
    const deferredQuery = useDeferredValue(query);
    const [activeIdx, setActiveIdx] = useState(0);
    const navigate = useNavigate();
    const { allThemes, selectTheme } = useTheme();
    const { engines } = useSearchEngines();
    const { canAccessPath, hasScope } = useSession();

    const { data: apps = [] } = useQuery({ ...sentinelQueries.launcherApps(false), enabled: open });
    const { data: workspaces = [] } = useQuery({ ...sentinelQueries.workspaces(), enabled: open });
    const { data: resources = [] } = useQuery({ ...sentinelQueries.resources(), enabled: open });
    const { data: commands = [] } = useQuery({ ...sentinelQueries.commands(), enabled: open });
    const { data: automations = [] } = useQuery({ ...sentinelQueries.automations(), enabled: open });
    const { data: articles = [] } = useQuery({
        ...sentinelQueries.feedArticles({ limit: 35 }),
        enabled: open,
    });
    const { data: houseAssets = [] } = useQuery({
        ...sentinelQueries.houseAssets(null),
        enabled: open,
    });
    const { data: houseCircuits = [] } = useQuery({
        ...sentinelQueries.houseCircuits(null),
        enabled: open,
    });
    const { data: houseDocs = [] } = useQuery({
        ...sentinelQueries.houseDocuments(),
        enabled: open,
    });
    const manualPageQueryTerm = deferredQuery.trim();
    const { data: manualPageHits = [] } = useQuery({
        queryKey: ["cmd-manual-pages", manualPageQueryTerm],
        queryFn: () => api.houseSearchManualPages(manualPageQueryTerm),
        enabled: open && manualPageQueryTerm.length >= 2 && (!activeChip || activeChip.prefix === "manual"),
        staleTime: 15_000,
    });
    const { data: ftsHits = [] } = useQuery({
        queryKey: ["cmd-fts-search", manualPageQueryTerm],
        queryFn: () => api.ftsSearch(manualPageQueryTerm, 10),
        enabled: open && manualPageQueryTerm.length >= 2 && !activeChip,
        staleTime: 15_000,
    });

    const close = useCallback(() => {
        onOpenChange(false);
        setQuery("");
        setActiveChip(null);
        setActiveIdx(0);
    }, [onOpenChange]);

    const swipe = useSwipeToDismiss({
        onDismiss: close,
        enabled: open,
        enableDetents: true,
        initialDetent: "large",
        mediumPeekRatio: 0.16,
        mobileOnly: true,
    });

    const setPopupRefs = useCallback(
        (node: HTMLElement | null) => {
            popupNodeRef.current = node;
            swipe.sheetRef(node);
        },
        [swipe],
    );

    // Keep mobile Search sheet cleanly between the iOS status bar and software keyboard
    useEffect(() => {
        if (!open || typeof window === "undefined") return;
        const vv = window.visualViewport;
        if (!vv) return;

        const syncViewport = () => {
            const el = popupNodeRef.current;
            if (!el) return;
            const isMobile = window.matchMedia("(max-width: 639px)").matches;
            if (!isMobile) {
                el.style.bottom = "";
                el.style.maxHeight = "";
                el.style.paddingBottom = "";
                return;
            }

            const visibleBottom = vv.offsetTop + vv.height;
            const keyboardInset = Math.max(0, Math.round(window.innerHeight - visibleBottom));

            if (keyboardInset > 60) {
                // Pin cleanly above keyboard and below the iPhone status bar / Dynamic Island
                const safeHeight = Math.max(220, Math.round(vv.height - 72));
                el.style.bottom = `${keyboardInset}px`;
                el.style.maxHeight = `${safeHeight}px`;
                el.style.paddingBottom = "0px";
                if (window.scrollY !== 0) {
                    window.scrollTo(0, 0);
                }
            } else {
                el.style.bottom = "";
                el.style.maxHeight = "";
                el.style.paddingBottom = "";
            }
        };

        syncViewport();
        vv.addEventListener("resize", syncViewport);
        vv.addEventListener("scroll", syncViewport);
        return () => {
            vv.removeEventListener("resize", syncViewport);
            vv.removeEventListener("scroll", syncViewport);
        };
    }, [open]);

    const go = (to: string, search?: Record<string, string>) => {
        close();
        void navigate({ to, search });
    };

    const handleInputChange = (nextVal: string) => {
        if (!activeChip) {
            const matched = matchShortcutChip(nextVal, engines, true);
            if (matched) {
                setActiveChip(matched.chip);
                setQuery(matched.rest);
                setActiveIdx(0);
                return;
            }
        }
        setQuery(nextVal);
        setActiveIdx(0);
    };

    const activateChip = (chip: SearchChip) => {
        setActiveChip(chip);
        setQuery("");
        setActiveIdx(0);
        inputRef.current?.focus();
    };

    const raw = deferredQuery.trim();
    const prefix = activeChip?.prefix ?? null;
    const term = raw;

    const actions: PaletteAction[] = [];

    // Active web search engine chip
    if (activeChip?.kind === "engine" && activeChip.url) {
        const targetUrl = term ? formatSearchUrl(activeChip.url, term) : activeChip.url;
        actions.push({
            id: `web-${activeChip.prefix}`,
            group: "Web Search",
            title: term
                ? `Search ${activeChip.name} for "${term}"`
                : `Type a query to search ${activeChip.name}…`,
            subtitle: term ? targetUrl : `Pattern: ${activeChip.url}`,
            badge: `${activeChip.prefix}:`,
            score: 140,
            icon: <Globe className="h-4 w-4 text-[var(--accent)]" />,
            onSelect: () => {
                if (!term) return;
                close();
                window.open(formatSearchUrl(activeChip.url ?? "", term), "_blank", "noopener,noreferrer");
            },
        });
    } else if (
        !activeChip &&
        (/^https?:\/\//i.test(raw) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(raw))
    ) {
        const target = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
        actions.push({
            id: "open-direct-url",
            group: "Direct URL",
            title: `Open ${target}`,
            badge: "URL",
            score: 115,
            icon: <ExternalLink className="h-4 w-4 text-[var(--accent)]" />,
            onSelect: () => {
                close();
                window.open(target, "_blank", "noopener,noreferrer");
            },
        });
    }

    // Apps & Bookmarks
    if (!prefix || prefix === "app") {
        for (const app of apps) {
            const s = fuzzyScore(
                term,
                `${app.name} ${app.group_name ?? ""} ${app.tags.join(" ")} ${app.url}`,
            );
            if (s > 0) {
                const boost = (app.favorite ? 12 : 0) + Math.min(15, app.launch_count);
                actions.push({
                    id: `app-${app.id}`,
                    group: "Applications & Bookmarks",
                    title: app.name,
                    subtitle: app.description || app.url.replace(/^https?:\/\//, ""),
                    badge: app.group_name ?? "App",
                    score: s + boost,
                    icon: <AppIcon icon={app.icon} size="sm" />,
                    onSelect: () => {
                        close();
                        launchAppUrl(app);
                    },
                });
            }
        }
    }

    // Workspaces
    if (!prefix || prefix === "ws") {
        for (const ws of workspaces) {
            const s = fuzzyScore(term, `${ws.name} ${ws.slug}`);
            if (s > 0) {
                actions.push({
                    id: `ws-${ws.id}`,
                    group: "Workspaces",
                    title: ws.name,
                    subtitle: ws.is_default ? "Default workspace" : "Personal workspace",
                    badge: "Workspace",
                    score: s + 8,
                    icon: <Compass className="h-4 w-4 text-[var(--accent)]" />,
                    onSelect: () => go("/", { ws: ws.slug }),
                });
            }
        }
    }

    // Themes (instant live switch)
    if (prefix === "theme" || (term.length >= 2 && !prefix)) {
        const themeCandidates = allThemes
            .map((t) => ({ t, s: fuzzyScore(term, `${t.name} ${t.family} ${t.mode}`) }))
            .filter((x) => x.s > 0)
            .sort((a, b) => b.s - a.s)
            .slice(0, prefix === "theme" ? 12 : 4);
        for (const { t, s } of themeCandidates) {
            actions.push({
                id: `theme-${t.id}`,
                group: "Switch Theme",
                title: t.name,
                subtitle: `${t.family} · ${t.mode}`,
                badge: "Theme",
                score: prefix === "theme" ? s + 40 : s - 10,
                icon: <Palette className="h-4 w-4 text-[var(--accent)]" />,
                onSelect: () => {
                    selectTheme(t.id);
                    close();
                },
            });
        }
    }

    // Navigation surfaces
    if (!prefix) {
        for (const item of getVisibleNavItems()) {
            if (!canAccessPath(item.path)) continue;
            const s = fuzzyScore(term, `${item.label} ${item.description} ${item.path}`);
            if (s > 0) {
                const Icon = item.icon;
                actions.push({
                    id: `nav-${item.id}`,
                    group: "Navigation",
                    title: item.label,
                    subtitle: item.description,
                    badge: item.path,
                    score: s + 4,
                    icon: <Icon className="h-4 w-4 text-[var(--text-muted)]" />,
                    onSelect: () => go(item.path),
                });
            }
        }
    }

    // Instant Smart Home Controls (Lights, Hue Scenes & Ecobee Thermostats)
    if (!prefix && hasScope("control")) {
        for (const r of resources) {
            const st =
                typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
            const kind = r.kind as string;

            if (kind === "light" || kind === "light_group" || kind === "outlet") {
                const isOn = st.on === true;
                const toggleVerb = isOn ? "Turn Off" : "Turn On";
                const s = fuzzyScore(term, `${toggleVerb} ${r.name} light toggle ${isOn ? "off" : "on"}`);
                if (s > 0) {
                    actions.push({
                        id: `quick-toggle-${r.id}`,
                        group: "Quick Smart Home",
                        title: `${toggleVerb} ${r.name}`,
                        subtitle: isOn ? "Currently On · instant toggle" : "Currently Off · instant toggle",
                        badge: isOn ? "On → Off" : "Off → On",
                        score: term.length > 0 ? s + 22 : s + 2,
                        icon: <Lightbulb className="h-4 w-4 text-[var(--status-warn)]" />,
                        onSelect: () => {
                            void api.executeCommand({
                                command_name: "switch.set_state",
                                resource_id: r.id,
                                input: { on: !isOn },
                            });
                            close();
                        },
                    });
                }

                const scenes = Array.isArray(st.scenes)
                    ? (st.scenes as Array<{ id: string; name: string }>)
                    : [];
                for (const sc of scenes) {
                    const scScore = fuzzyScore(term, `${sc.name} ${r.name} hue scene`);
                    if (scScore > 0 && term.length >= 2) {
                        actions.push({
                            id: `quick-scene-${r.id}-${sc.id}`,
                            group: "Quick Smart Home",
                            title: `Scene: ${sc.name} (${r.name})`,
                            subtitle: `Activate Philips Hue scene on ${r.name}`,
                            badge: "Hue Scene",
                            score: scScore + 26,
                            icon: <Sparkles className="h-4 w-4 text-[var(--accent)]" />,
                            onSelect: () => {
                                void api.executeCommand({
                                    command_name: "scene.activate",
                                    resource_id: r.id,
                                    input: { scene_id: sc.id },
                                });
                                close();
                            },
                        });
                    }
                }
            }

            if (kind === "thermostat" && term.length >= 2) {
                const curTarget =
                    typeof st.target_temp_f === "number"
                        ? Math.round(st.target_temp_f)
                        : typeof st.current_temp_f === "number"
                          ? Math.round(st.current_temp_f)
                          : 70;
                const upScore = fuzzyScore(term, `${r.name} warmer up heat +1 temperature`);
                if (upScore > 0) {
                    actions.push({
                        id: `quick-temp-up-${r.id}`,
                        group: "Quick Smart Home",
                        title: `${r.name} → ${curTarget + 1}°F (+1°)`,
                        subtitle: "Raise Ecobee target temperature",
                        badge: "Climate",
                        score: upScore + 18,
                        icon: <Thermometer className="h-4 w-4 text-[var(--accent)]" />,
                        onSelect: () => {
                            void api.executeCommand({
                                command_name: "climate.set_target_temperature",
                                resource_id: r.id,
                                input: { target_temp_f: Math.min(85, curTarget + 1) },
                            });
                            close();
                        },
                    });
                }
                const downScore = fuzzyScore(term, `${r.name} cooler down cool -1 temperature`);
                if (downScore > 0) {
                    actions.push({
                        id: `quick-temp-down-${r.id}`,
                        group: "Quick Smart Home",
                        title: `${r.name} → ${curTarget - 1}°F (-1°)`,
                        subtitle: "Lower Ecobee target temperature",
                        badge: "Climate",
                        score: downScore + 18,
                        icon: <Thermometer className="h-4 w-4 text-[var(--status-info)]" />,
                        onSelect: () => {
                            void api.executeCommand({
                                command_name: "climate.set_target_temperature",
                                resource_id: r.id,
                                input: { target_temp_f: Math.max(55, curTarget - 1) },
                            });
                            close();
                        },
                    });
                }
            }
        }
    }

    // Household Resources & Cameras
    if (!prefix || prefix === "cam" || prefix === "net") {
        for (const r of resources) {
            if (prefix === "cam" && r.kind !== "camera" && r.kind !== "doorbell") continue;
            const s = fuzzyScore(term, `${r.name} ${r.kind} ${r.model ?? ""}`);
            if (s > 0) {
                actions.push({
                    id: `res-${r.id}`,
                    group: "Household Resources",
                    title: r.name,
                    subtitle: `${r.kind.replace(/_/g, " ")} · ${r.health}`,
                    badge: r.kind,
                    score: prefix ? s + 30 : s,
                    icon: <Box className="h-4 w-4 text-[var(--text-muted)]" />,
                    onSelect: () => go(`/resources/${r.id}`),
                });
            }
        }
    }

    // SQLite FTS5 Universal Deep Search (Manuals, Maintenance, AI Chats, Memories & Articles)
    if (!prefix && term.length >= 2 && ftsHits.length > 0) {
        const seen = new Set<string>();
        for (const hit of ftsHits) {
            // Avoid duplicating PDF page matches already shown right below
            if (hit.kind === "manual") continue;
            const key = `${hit.kind}:${hit.item_id}:${hit.title}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const cleanSnippet = hit.snippet.replace(/[«»]/g, "");
            const badgeLabel =
                hit.kind === "chat"
                    ? "AI Chat"
                    : hit.kind === "memory"
                      ? "Memory"
                      : hit.kind === "maintenance"
                        ? "Service"
                        : hit.kind === "article"
                          ? "Reader"
                          : "House";
            actions.push({
                id: `fts-${hit.kind}-${hit.item_id}-${seen.size}`,
                group: "Deep Search (FTS5)",
                title: hit.title,
                subtitle: cleanSnippet || hit.subtitle,
                badge: badgeLabel,
                score: 74,
                icon: <Sparkles className="h-4 w-4 text-[var(--accent)]" />,
                onSelect: () => go(hit.route),
            });
        }
    }

    // House Manual Full-Text Page Matches (inside archived PDFs)
    if ((!prefix || prefix === "manual") && term.length >= 2) {
        for (const hit of manualPageHits.slice(0, prefix === "manual" ? 12 : 5)) {
            actions.push({
                id: `manual-page-${hit.document_id}-p${hit.page_number}`,
                group: "Manual Pages (PDF)",
                title: `${hit.document_title} — p.${hit.page_number}`,
                subtitle: hit.snippet,
                badge: `p.${hit.page_number}`,
                score: prefix === "manual" ? 110 : 68,
                icon: <BookOpen className="h-4 w-4 text-[var(--accent)]" />,
                onSelect: () => go("/house/manuals", { q: term }),
            });
        }
    }

    // House Equipment, Circuits & Manuals
    if (!prefix || prefix === "manual") {
        if (!prefix) {
            for (const ha of houseAssets) {
                const s = fuzzyScore(
                    term,
                    `${ha.name} ${ha.id} ${ha.manufacturer ?? ""} ${ha.model ?? ""} ${ha.candidate_model ?? ""} ${ha.category}`,
                );
                if (s > 0) {
                    actions.push({
                        id: `house-asset-${ha.id}`,
                        group: "House Equipment",
                        title: ha.name,
                        subtitle: [ha.manufacturer, ha.model ?? ha.candidate_model, ha.location_text]
                            .filter(Boolean)
                            .join(" · "),
                        badge: ha.category,
                        score: term.length > 0 ? s + 8 : s - 15,
                        icon: <House className="h-4 w-4 text-[var(--accent)]" />,
                        onSelect: () => go(`/house/assets/${ha.id}`),
                    });
                }
            }
        }
        if (term.length >= 2 || prefix === "manual") {
            if (!prefix) {
                for (const hc of houseCircuits) {
                    const s = fuzzyScore(
                        term,
                        `${hc.label_verbatim} ${hc.positions.join(" ")} ${hc.panel_asset_id} ${hc.amperes ?? ""}`,
                    );
                    if (s > 0) {
                        actions.push({
                            id: `house-circuit-${hc.id}`,
                            group: "Electrical Circuits",
                            title: `Pos ${hc.positions.join("–")}: ${hc.label_verbatim}`,
                            subtitle: `${hc.panel_asset_id} · ${hc.pole_count}P${hc.amperes ? ` · ${hc.amperes}A` : ""}`,
                            badge: "Circuit",
                            score: s + 4,
                            icon: <Zap className="h-4 w-4 text-[var(--status-warn)]" />,
                            onSelect: () => go("/house/electrical"),
                        });
                    }
                }
            }
            for (const hd of houseDocs) {
                const s = fuzzyScore(
                    term,
                    `${hd.title} ${hd.document_number ?? ""} ${hd.applicability ?? ""}`,
                );
                if (s > 0) {
                    actions.push({
                        id: `house-doc-${hd.id}`,
                        group: "House Manuals",
                        title: hd.title,
                        subtitle:
                            hd.archive_status === "downloaded_original_pdf" ||
                            hd.archive_status === "user_uploaded"
                                ? `Archived PDF${hd.page_count ? ` · ${hd.page_count}p` : ""}${hd.archived_revision ? ` · Rev ${hd.archived_revision}` : ""}`
                                : "External reference link",
                        badge: hd.match_scope.replaceAll("_", " "),
                        score: prefix === "manual" ? s + 30 : s,
                        icon: <BookOpen className="h-4 w-4 text-[var(--text-muted)]" />,
                        onSelect: () => go("/house/manuals", term ? { q: term } : undefined),
                    });
                }
            }
        }
    }

    // RSS Articles
    if (prefix === "rss" || (term.length >= 2 && !prefix)) {
        for (const a of articles) {
            const s = fuzzyScore(term, `${a.title} ${a.summary ?? ""}`);
            if (s > 0) {
                actions.push({
                    id: `rss-${a.id}`,
                    group: "RSS Articles",
                    title: a.title,
                    subtitle: a.author ?? "Aggregated feed",
                    badge: a.is_read ? "Read" : "Unread",
                    score: prefix === "rss" ? s + 35 : s - 12,
                    icon: <Rss className="h-4 w-4 text-[var(--accent)]" />,
                    onSelect: () => {
                        if (a.url) {
                            void api.markArticleState(a.id, { is_read: true });
                            close();
                            window.open(a.url, "_blank", "noopener,noreferrer");
                        } else {
                            go("/reader");
                        }
                    },
                });
            }
        }
    }

    // Automations
    if (!prefix) {
        for (const auto of automations.filter((a) => a.enabled)) {
            const s = fuzzyScore(term, auto.name);
            if (s > 0) {
                actions.push({
                    id: `auto-${auto.id}`,
                    group: "Automations",
                    title: `Trigger: ${auto.name}`,
                    badge: "Run",
                    score: s - 4,
                    icon: <Workflow className="h-4 w-4 text-[var(--accent)]" />,
                    onSelect: () => {
                        void api.executeCommand({
                            command_name: "automation.trigger",
                            input: { automation_id: auto.id },
                        });
                        close();
                    },
                });
            }
        }
    }

    // Canonical Commands
    if (!prefix) {
        for (const c of commands) {
            const s = fuzzyScore(term, `${c.name} ${c.title}`);
            if (s > 0) {
                actions.push({
                    id: `cmd-${c.name}`,
                    group: "Canonical Commands",
                    title: c.name,
                    subtitle: c.title,
                    badge: c.required_scope,
                    score: s - 8,
                    icon: <Terminal className="h-4 w-4 text-[var(--accent)]" />,
                    onSelect: () => go("/ai-api"),
                });
            }
        }
    }

    // Search shortcut management action when searching for shortcuts/engines
    if (!prefix && raw.length >= 2) {
        const s = fuzzyScore(raw, "search shortcuts custom engines %s pattern settings");
        if (s > 0) {
            actions.push({
                id: "settings-search-shortcuts",
                group: "Settings",
                title: "Configure Search Shortcuts & Custom Engines",
                subtitle: "Add custom prefixes with %s URL patterns in System Settings",
                badge: "Settings",
                score: s + 10,
                icon: <Settings2 className="h-4 w-4 text-[var(--accent)]" />,
                onSelect: () => go("/system"),
            });
        }
    }

    const sorted = actions.sort((a, b) => b.score - a.score).slice(0, 24);
    const boundedIdx = sorted.length > 0 ? Math.min(activeIdx, sorted.length - 1) : 0;

    // Group sorted results while preserving their flat navigation index
    const groupedResults: Array<{
        group: string;
        entries: Array<{ item: PaletteAction; flatIdx: number }>;
    }> = [];
    const groupMap = new Map<string, Array<{ item: PaletteAction; flatIdx: number }>>();
    for (let i = 0; i < sorted.length; i++) {
        const item = sorted[i];
        if (!item) continue;
        let bucket = groupMap.get(item.group);
        if (!bucket) {
            bucket = [];
            groupMap.set(item.group, bucket);
            groupedResults.push({ group: item.group, entries: bucket });
        }
        bucket.push({ item, flatIdx: i });
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Backspace" && !query && activeChip) {
            e.preventDefault();
            setActiveChip(null);
            setActiveIdx(0);
            return;
        }
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIdx((i) => (sorted.length ? (i + 1) % sorted.length : 0));
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIdx((i) => (sorted.length ? (i - 1 + sorted.length) % sorted.length : 0));
        } else if (e.key === "Enter" && sorted[boundedIdx]) {
            e.preventDefault();
            sorted[boundedIdx].onSelect();
        }
    };

    const inputPlaceholder = activeChip
        ? activeChip.kind === "engine"
            ? `Search ${activeChip.name}…`
            : (BUILTIN_SCOPE_CHIPS[activeChip.prefix]?.placeholder ?? `Filter ${activeChip.name}…`)
        : "Search devices, cameras, house, or commands…";

    return (
        <Dialog.Root
            open={open}
            onOpenChange={(nextOpen) => {
                if (nextOpen) {
                    onOpenChange(true);
                } else {
                    swipe.dismissAnimated();
                }
            }}
        >
            <Dialog.Portal>
                <Dialog.Backdrop
                    ref={swipe.overlayRef}
                    className="sentinel-backdrop-in fixed inset-0 z-[65] bg-black/55 sm:backdrop-blur-[4px]"
                />
                <Dialog.Popup
                    ref={setPopupRefs}
                    initialFocus={(openType) => {
                        const isCoarse =
                            openType === "touch" ||
                            (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
                        return isCoarse ? false : inputRef.current;
                    }}
                    className="sentinel-responsive-sheet-in sentinel-glass-sheet fixed inset-x-0 bottom-0 z-[70] flex max-h-[86dvh] flex-col overflow-hidden rounded-t-[24px] text-[var(--text-primary)] pb-[env(safe-area-inset-bottom,0px)] sm:inset-auto sm:top-[10dvh] sm:left-1/2 sm:max-h-[76dvh] sm:w-[min(660px,94vw)] sm:-translate-x-1/2 sm:rounded-2xl sm:border sm:border-[var(--border-strong)]/55 sm:pb-0"
                >
                    {/* Swipe-down Handle + Inset Search Input */}
                    <div
                        ref={swipe.handleRef}
                        style={{ touchAction: "none" }}
                        className="shrink-0 select-none border-b border-[var(--border-subtle)]/70 px-4 pt-2 pb-3 sm:px-3.5 sm:py-3"
                    >
                        <div className="mb-2.5 flex justify-center sm:hidden" aria-hidden="true">
                            <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                        </div>
                        <div className="flex items-center gap-2">
                            <div className="sentinel-search-shell flex min-h-[46px] min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 px-3 transition-colors sm:min-h-[40px] sm:bg-[var(--bg-canvas)]/60">
                                <Search className="h-4.5 w-4.5 shrink-0 text-[var(--accent)] sm:h-4 sm:w-4" />
                                {activeChip && (
                                    <span className="sentinel-nav-pill-active inline-flex shrink-0 items-center gap-1.5 rounded-full py-0.5 pr-1.5 pl-2.5 text-[12px] font-medium">
                                        <span className="font-semibold">{activeChip.name}</span>
                                        <span className="font-mono text-[10.5px] opacity-75">
                                            {activeChip.prefix}:
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setActiveChip(null);
                                                inputRef.current?.focus();
                                            }}
                                            aria-label={`Remove ${activeChip.name} shortcut`}
                                            className="flex h-4.5 w-4.5 cursor-pointer items-center justify-center rounded-full hover:bg-[var(--accent)]/20"
                                        >
                                            <X className="h-3 w-3" />
                                        </button>
                                    </span>
                                )}
                                <input
                                    ref={inputRef}
                                    value={query}
                                    onChange={(e) => handleInputChange(e.target.value)}
                                    onKeyDown={handleKeyDown}
                                    enterKeyHint="search"
                                    placeholder={inputPlaceholder}
                                    className="sentinel-bare-input min-w-0 flex-1 bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] sm:text-[14px]"
                                />
                                {query.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setQuery("");
                                            setActiveIdx(0);
                                            inputRef.current?.focus();
                                        }}
                                        aria-label="Clear search"
                                        className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={swipe.dismissAnimated}
                                aria-label="Close search"
                                className="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center rounded-xl px-2.5 font-mono text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:hidden"
                            >
                                Done
                            </button>
                            <Kbd size="sm" className="hidden md:inline-flex">
                                Esc
                            </Kbd>
                        </div>
                    </div>

                    {/* Grouped Results List */}
                    <div
                        ref={swipe.bodyRef}
                        onScroll={() => {
                            if (
                                typeof window !== "undefined" &&
                                window.matchMedia("(pointer: coarse)").matches &&
                                document.activeElement instanceof HTMLInputElement
                            ) {
                                document.activeElement.blur();
                            }
                        }}
                        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 py-2 sm:px-2"
                    >
                        {sorted.length === 0 ? (
                            <div className="px-4 py-10 text-center text-[13.5px] text-[var(--text-muted)] sm:text-[12.5px]">
                                No matches. Try typing a shortcut prefix like{" "}
                                {engines.slice(0, 4).map((e) => (
                                    <button
                                        key={e.prefix}
                                        type="button"
                                        onClick={() =>
                                            activateChip({
                                                prefix: e.prefix,
                                                name: e.name,
                                                kind: "engine",
                                                url: e.url,
                                            })
                                        }
                                        className="mx-0.5 inline-flex min-h-[36px] cursor-pointer items-center rounded-md border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/65 px-2.5 py-0.5 font-mono text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)] md:min-h-0 md:px-2"
                                    >
                                        {e.prefix}:
                                    </button>
                                ))}
                                or <code className="font-mono text-[var(--text-secondary)]">theme:</code>,{" "}
                                <code className="font-mono text-[var(--text-secondary)]">rss:</code>,{" "}
                                <code className="font-mono text-[var(--text-secondary)]">cam:</code>
                            </div>
                        ) : (
                            <div className="space-y-2.5 pb-1">
                                {groupedResults.map((section) => (
                                    <div key={section.group} className="space-y-0.5">
                                        <div className="px-2.5 pt-1 pb-1 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                                            {section.group}
                                        </div>
                                        {section.entries.map(({ item, flatIdx }) => {
                                            const active = flatIdx === boundedIdx;
                                            return (
                                                <button
                                                    key={item.id}
                                                    type="button"
                                                    onMouseEnter={() => setActiveIdx(flatIdx)}
                                                    onClick={item.onSelect}
                                                    className={`group flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors sm:min-h-[42px] sm:py-1.5 ${
                                                        active
                                                            ? "bg-[var(--bg-subtle)]/90 text-[var(--text-primary)] shadow-[inset_2px_0_0_var(--accent)]"
                                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/55 hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    <span className="flex min-w-0 items-center gap-3 sm:gap-2.5">
                                                        <span
                                                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors sm:h-7 sm:w-7 ${
                                                                active
                                                                    ? "sentinel-nav-pill-active"
                                                                    : "bg-[var(--bg-canvas)]/55 text-[var(--text-muted)]"
                                                            }`}
                                                        >
                                                            {item.icon}
                                                        </span>
                                                        <span className="min-w-0">
                                                            <span className="block truncate text-[14.5px] font-medium text-[var(--text-primary)] sm:text-[13px]">
                                                                {item.title}
                                                            </span>
                                                            {item.subtitle && (
                                                                <span className="block truncate text-[12px] text-[var(--text-muted)] sm:text-[11px]">
                                                                    {item.subtitle}
                                                                </span>
                                                            )}
                                                        </span>
                                                    </span>
                                                    <span className="flex shrink-0 items-center gap-2">
                                                        <span
                                                            className={`rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] ${
                                                                active
                                                                    ? "border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                    : "border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45 text-[var(--text-muted)]"
                                                            }`}
                                                        >
                                                            {item.badge ?? item.group}
                                                        </span>
                                                        <ArrowRight
                                                            className={`h-3.5 w-3.5 transition-transform sm:h-3 sm:w-3 ${
                                                                active
                                                                    ? "translate-x-0.5 text-[var(--accent)]"
                                                                    : "text-[var(--text-muted)] opacity-60"
                                                            }`}
                                                        />
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Sleek Single-Row Footer */}
                    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)]/65 bg-[var(--bg-canvas)]/45 px-3.5 py-2.5 text-[11.5px] text-[var(--text-muted)] sm:py-2 sm:text-[10.5px]">
                        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                            <span className="hidden shrink-0 font-mono text-[10px] uppercase tracking-wider sm:inline">
                                Prefixes
                            </span>
                            {engines.slice(0, 5).map((eng) => (
                                <button
                                    key={eng.prefix}
                                    type="button"
                                    onClick={() =>
                                        activateChip({
                                            prefix: eng.prefix,
                                            name: eng.name,
                                            kind: "engine",
                                            url: eng.url,
                                        })
                                    }
                                    title={`${eng.name} (${eng.url})`}
                                    className="min-h-[36px] shrink-0 cursor-pointer rounded-md border border-[var(--border-subtle)]/70 bg-[var(--bg-surface-solid)]/80 px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--accent)] md:min-h-0 md:px-1.5 md:text-[10px]"
                                >
                                    {eng.prefix}:
                                </button>
                            ))}
                            {(["manual", "theme", "rss", "cam"] as const).map((sc) => (
                                <button
                                    key={sc}
                                    type="button"
                                    onClick={() =>
                                        activateChip({
                                            prefix: sc,
                                            name: BUILTIN_SCOPE_CHIPS[sc]?.name ?? sc,
                                            kind: "scope",
                                        })
                                    }
                                    className="min-h-[36px] shrink-0 cursor-pointer rounded-md border border-[var(--border-subtle)]/70 bg-[var(--bg-surface-solid)]/80 px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)] transition hover:border-[var(--accent)]/50 hover:text-[var(--accent)] md:min-h-0 md:px-1.5 md:text-[10px]"
                                >
                                    {sc}:
                                </button>
                            ))}
                        </div>
                        <span className="flex shrink-0 items-center gap-2 font-mono">
                            <button
                                type="button"
                                onClick={() => go("/system")}
                                className="cursor-pointer font-sans text-[12px] font-medium text-[var(--accent)] hover:underline sm:text-[10.5px]"
                            >
                                + Customize
                            </button>
                            <span className="hidden shrink-0 items-center gap-1 md:inline-flex">
                                <Kbd size="xs">↑</Kbd>
                                <Kbd size="xs">↓</Kbd>
                                <span className="mx-0.5 opacity-45">·</span>
                                <Kbd size="xs">↵</Kbd>
                            </span>
                        </span>
                    </div>
                </Dialog.Popup>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
