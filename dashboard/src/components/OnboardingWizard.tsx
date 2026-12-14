import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowRight,
    CheckCircle2,
    Home,
    Layout,
    Loader2,
    LocateFixed,
    MapPin,
    Radar,
    Search,
    ShieldCheck,
    Smartphone,
    Sparkles,
} from "lucide-react";
import { api, sentinelQueries, type IntegrationUiSchema } from "../api/client";
import { searchWeatherLocations, useLocalWeather, type GeocodingMatch } from "../hooks/useLocalWeather";
import { useUiStore, type WeatherLocationPref } from "../store/uiStore";
import { useTheme } from "../theme/useTheme";
import { SentinelLogo } from "./SentinelLogo";
import { Badge, Button, ModalDialog } from "./ui";
import { toast } from "../store/toastStore";

export function OnboardingWizard({
    open,
    onOpenChange,
    onNavigate,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onNavigate: (path: string) => void;
}) {
    const queryClient = useQueryClient();
    const { allSkins, activeSkin, selectSkin } = useTheme();
    const { location: currentWeatherLoc, configured: weatherConfigured } = useLocalWeather();
    const setWeatherLocationStore = useUiStore((s) => s.setWeatherLocation);

    const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
    const [householdName, setHouseholdName] = useState("My Home");
    const [cityQuery, setCityQuery] = useState("");
    const [unit, setUnit] = useState<"F" | "C">(currentWeatherLoc.unit);
    const [matches, setMatches] = useState<GeocodingMatch[]>([]);
    const [searchingCity, setSearchingCity] = useState(false);
    const [selectedLoc, setSelectedLoc] = useState<WeatherLocationPref | null>(
        weatherConfigured ? currentWeatherLoc : null,
    );
    const [geoError, setGeoError] = useState<string | null>(null);
    const [savingHome, setSavingHome] = useState(false);

    const { data: discovered = [] } = useQuery({
        ...sentinelQueries.discoveredDevices(),
        enabled: open && step === 1,
    });
    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
        enabled: open && step === 1,
        staleTime: 60_000,
    });

    const scanMut = useMutation({
        mutationFn: api.triggerDiscoveryScan,
        onSuccess: (list) => {
            queryClient.setQueryData(["discovered-devices"], list);
            toast.ok(`Found ${list.length} device${list.length === 1 ? "" : "s"} on your network`);
        },
    });

    const finishOnboarding = async (goToPath?: string) => {
        try {
            await api.putPreference("onboarding_completed", {
                completed: true,
                completed_at: new Date().toISOString(),
            });
            queryClient.setQueryData(["preference", "onboarding_completed"], { completed: true });
        } catch {
            // ignore non-critical pref errors
        }
        onOpenChange(false);
        if (goToPath) {
            onNavigate(goToPath);
        }
    };

    const handleCitySearch = async () => {
        if (cityQuery.trim().length < 2) return;
        setSearchingCity(true);
        setGeoError(null);
        try {
            const res = await searchWeatherLocations(cityQuery);
            setMatches(res);
            if (res.length === 0) setGeoError("No matching cities found.");
        } catch {
            setGeoError("Location lookup failed — check internet connectivity.");
        } finally {
            setSearchingCity(false);
        }
    };

    const handleBrowserGeo = () => {
        if (typeof navigator === "undefined" || !navigator.geolocation) {
            setGeoError("Browser geolocation unavailable.");
            return;
        }
        setGeoError(null);
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setSelectedLoc({
                    label: "Current Location",
                    latitude: Number(pos.coords.latitude.toFixed(4)),
                    longitude: Number(pos.coords.longitude.toFixed(4)),
                    unit,
                });
            },
            () => setGeoError("Permission denied — search by city name instead."),
            { timeout: 8_000 },
        );
    };

    const handleSaveStepOne = async () => {
        setSavingHome(true);
        try {
            const cleanName = householdName.trim() || "My Home";
            await api.putPreference("household_profile", { name: cleanName });
            queryClient.setQueryData(["preference", "household_profile"], { name: cleanName });
            if (selectedLoc) {
                const locWithUnit: WeatherLocationPref = { ...selectedLoc, unit };
                setWeatherLocationStore(locWithUnit);
                await api.putPreference("home_location", locWithUnit);
                queryClient.setQueryData(["preference", "home_location"], locWithUnit);
            }
            setStep(1);
            // Trigger LAN discovery automatically when entering step 2
            scanMut.mutate();
        } catch {
            toast.err("Could not save household settings");
        } finally {
            setSavingHome(false);
        }
    };

    const stepLabels = [
        { idx: 0, label: "Your Home", Icon: Home },
        { idx: 1, label: "Discover Devices", Icon: Radar },
        { idx: 2, label: "Choose Skin", Icon: Layout },
        { idx: 3, label: "Phone & HTTPS", Icon: Smartphone },
    ] as const;

    return (
        <ModalDialog
            open={open}
            onOpenChange={(next) => {
                if (!next) {
                    void finishOnboarding();
                } else {
                    onOpenChange(true);
                }
            }}
            title="Welcome to Sentinel"
            description="Let's set up your household hub in under two minutes. Everything runs privately on your own hardware."
            size="lg"
        >
            <div className="space-y-5">
                {/* Step indicator */}
                <div className="grid grid-cols-4 gap-1.5">
                    {stepLabels.map(({ idx, label, Icon }) => {
                        const active = step === idx;
                        const done = step > idx;
                        return (
                            <button
                                key={idx}
                                type="button"
                                onClick={() => setStep(idx)}
                                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                                    active
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : done
                                          ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                          : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[var(--text-muted)]"
                                }`}
                            >
                                <Icon className="h-3.5 w-3.5 shrink-0" />
                                <span className="hidden truncate sm:inline">{label}</span>
                            </button>
                        );
                    })}
                </div>

                {/* Step 0: Household Name & City/Weather/Solar */}
                {step === 0 && (
                    <div className="space-y-4">
                        <div className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5">
                            <SentinelLogo size={42} />
                            <div>
                                <div className="text-sm font-semibold text-[var(--text-primary)]">
                                    Name your household & set your location
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                    Used for local weather forecasts and accurate sunrise/sunset automations.
                                </div>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div className="sm:col-span-2">
                                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                    Household Name
                                </label>
                                <input
                                    value={householdName}
                                    onChange={(e) => setHouseholdName(e.target.value)}
                                    placeholder="e.g. Maple Street Home"
                                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                    Temperature Unit
                                </label>
                                <div className="grid h-10 grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-1">
                                    {(["F", "C"] as const).map((u) => (
                                        <button
                                            key={u}
                                            type="button"
                                            onClick={() => setUnit(u)}
                                            className={`cursor-pointer rounded-lg text-xs font-semibold transition ${
                                                unit === u
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "text-[var(--text-secondary)]"
                                            }`}
                                        >
                                            °{u}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>

                        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5">
                            <div className="flex items-center justify-between gap-2">
                                <label className="text-xs font-medium text-[var(--text-secondary)]">
                                    Home City (Optional)
                                </label>
                                <button
                                    type="button"
                                    onClick={handleBrowserGeo}
                                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                                >
                                    <LocateFixed className="h-3.5 w-3.5" />
                                    Use browser location
                                </button>
                            </div>
                            <div className="flex gap-2">
                                <input
                                    value={cityQuery}
                                    onChange={(e) => setCityQuery(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            void handleCitySearch();
                                        }
                                    }}
                                    placeholder="Search city or town (e.g. Denver, Seattle, Austin)…"
                                    className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                                />
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={searchingCity}
                                    onClick={() => void handleCitySearch()}
                                >
                                    {searchingCity ? (
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                    ) : (
                                        <Search className="h-4 w-4" />
                                    )}
                                    Find
                                </Button>
                            </div>
                            {selectedLoc && (
                                <div className="flex items-center gap-2 rounded-xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] px-3 py-2 text-xs text-[var(--status-ok)]">
                                    <MapPin className="h-3.5 w-3.5 shrink-0" />
                                    <span>
                                        Selected: <strong>{selectedLoc.label}</strong> ({selectedLoc.latitude}
                                        , {selectedLoc.longitude})
                                    </span>
                                </div>
                            )}
                            {geoError && <p className="text-xs text-[var(--status-warn)]">{geoError}</p>}
                            {matches.length > 0 && (
                                <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                                    {matches.map((m) => (
                                        <button
                                            key={m.id}
                                            type="button"
                                            onClick={() => {
                                                setSelectedLoc({
                                                    label: m.admin1 ? `${m.name}, ${m.admin1}` : m.name,
                                                    latitude: Number(m.latitude.toFixed(4)),
                                                    longitude: Number(m.longitude.toFixed(4)),
                                                    unit,
                                                });
                                                setMatches([]);
                                                setCityQuery("");
                                            }}
                                            className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs hover:bg-[var(--bg-hover)]"
                                        >
                                            <span className="font-medium text-[var(--text-primary)]">
                                                {m.name}
                                                {m.admin1 ? `, ${m.admin1}` : ""}
                                            </span>
                                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                {m.country_code}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="flex items-center justify-between pt-2">
                            <Button variant="ghost" onClick={() => void finishOnboarding()}>
                                Skip Setup
                            </Button>
                            <Button
                                variant="primary"
                                disabled={savingHome}
                                onClick={() => void handleSaveStepOne()}
                            >
                                {savingHome && <Loader2 className="h-4 w-4 animate-spin" />}
                                Save & Scan Network
                                <ArrowRight className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>
                )}

                {/* Step 1: LAN Auto-Discovery */}
                {step === 1 && (
                    <div className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                    Local Network Auto-Discovery
                                </h3>
                                <p className="text-xs text-[var(--text-muted)]">
                                    Sentinel scans your LAN over mDNS &amp; SSDP for local cameras, lighting
                                    bridges, thermostats, and smart outlets.
                                </p>
                            </div>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={scanMut.isPending}
                                onClick={() => scanMut.mutate()}
                            >
                                {scanMut.isPending ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <Radar className="h-3.5 w-3.5" />
                                )}
                                Rescan LAN
                            </Button>
                        </div>

                        {scanMut.isPending && discovered.length === 0 ? (
                            <div className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 py-10 text-xs text-[var(--text-secondary)]">
                                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                                Scanning local network for smart-home hardware…
                            </div>
                        ) : discovered.length > 0 ? (
                            <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                                {discovered.map((d) => (
                                    <div
                                        key={`${d.provider_key}-${d.host}-${d.port}`}
                                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5"
                                    >
                                        <div className="min-w-0">
                                            <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                {d.display_name}
                                            </div>
                                            <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                {d.host}
                                                {d.port ? `:${d.port}` : ""} · {d.provider_key}
                                            </div>
                                        </div>
                                        <Badge tone="ok">Found</Badge>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4 text-xs leading-relaxed text-[var(--text-secondary)]">
                                <p>
                                    No mDNS/SSDP devices responded yet — that is normal if Sentinel is running
                                    in bridged Docker networking or across VLANs. You can connect any
                                    integration manually in <strong>Integrations</strong>:
                                </p>
                                {descriptors.length > 0 && (
                                    <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                                        {descriptors.map((desc) => {
                                            const ui = (desc.ui_schema ?? {}) as IntegrationUiSchema;
                                            const categoryLabel =
                                                typeof ui.category === "string" && ui.category.trim()
                                                    ? ui.category.replaceAll("_", " ")
                                                    : "integration";
                                            const flowCount = desc.setup_flows?.length ?? 0;
                                            return (
                                                <button
                                                    key={desc.provider_key}
                                                    type="button"
                                                    onClick={() => void finishOnboarding("/integrations")}
                                                    className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-left transition hover:border-[var(--accent)]"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                                            {desc.display_name}
                                                        </div>
                                                        <div className="truncate text-[10px] capitalize text-[var(--text-muted)]">
                                                            {categoryLabel}
                                                            {flowCount > 0
                                                                ? ` · ${flowCount} setup flows`
                                                                : ""}
                                                        </div>
                                                    </div>
                                                    <ArrowRight className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                            <Button variant="ghost" onClick={() => setStep(0)}>
                                Back
                            </Button>
                            <div className="flex items-center gap-2">
                                <Button
                                    variant="secondary"
                                    onClick={() => void finishOnboarding("/integrations")}
                                >
                                    Open Integrations Now
                                </Button>
                                <Button variant="primary" onClick={() => setStep(2)}>
                                    Pick a Skin
                                    <ArrowRight className="h-4 w-4" />
                                </Button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Step 2: Pick a Winamp-Style Full-Layout Skin */}
                {step === 2 && (
                    <div className="space-y-4">
                        <div>
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Choose Your Layout Skin
                            </h3>
                            <p className="text-xs text-[var(--text-muted)]">
                                Skins change Sentinel&apos;s entire navigation structure and hardware feel —
                                and you can create or install community skins anytime in Appearance.
                            </p>
                        </div>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            {allSkins.slice(0, 6).map((skin) => {
                                const active = skin.id === activeSkin.id;
                                return (
                                    <button
                                        key={skin.id}
                                        type="button"
                                        onClick={() => selectSkin(skin.id)}
                                        className={`flex cursor-pointer items-start justify-between gap-2 rounded-2xl border p-3.5 text-left transition ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent)]/40"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]"
                                        }`}
                                    >
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                                                <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                <span className="truncate">{skin.name}</span>
                                            </div>
                                            <p className="mt-1 line-clamp-2 text-xs text-[var(--text-secondary)]">
                                                {skin.description}
                                            </p>
                                            <div className="mt-2 flex gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                                                <span>{skin.layout.shell}</span>
                                                <span>·</span>
                                                <span>{skin.layout.surface}</span>
                                            </div>
                                        </div>
                                        {active && (
                                            <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" />
                                        )}
                                    </button>
                                );
                            })}
                        </div>

                        <div className="flex items-center justify-between pt-2">
                            <Button variant="ghost" onClick={() => setStep(1)}>
                                Back
                            </Button>
                            <Button variant="primary" onClick={() => setStep(3)}>
                                Mobile & HTTPS Tips
                                <ArrowRight className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>
                )}

                {/* Step 3: Remote HTTPS & iPhone/iPad PWA */}
                {step === 3 && (
                    <div className="space-y-4">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                                    <ShieldCheck className="h-4 w-4 text-[var(--status-ok)]" />
                                    Private Remote Access (HTTPS)
                                </div>
                                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                                    Sentinel works out of the box on your local LAN. To unlock Face ID
                                    passkeys, push notifications, and secure away-from-home access, put
                                    Sentinel behind <strong>Tailscale Serve</strong> (1 command:{" "}
                                    <code className="font-mono">tailscale serve --bg 8443</code>) or Caddy /
                                    Cloudflare Tunnel.
                                </p>
                            </div>
                            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                                    <Smartphone className="h-4 w-4 text-[var(--accent)]" />
                                    Install as Native App (iOS / Android)
                                </div>
                                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                                    Open Sentinel in Safari on iPhone or iPad, tap{" "}
                                    <strong>Share → Add to Home Screen</strong>, and sign in with Face ID. You
                                    can also invite family members with their own accounts and custom skins
                                    under <strong>People &amp; Settings</strong>.
                                </p>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                            <Button variant="ghost" onClick={() => setStep(2)}>
                                Back
                            </Button>
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    variant="secondary"
                                    onClick={() => void finishOnboarding("/integrations")}
                                >
                                    Connect Devices
                                </Button>
                                <Button variant="primary" onClick={() => void finishOnboarding("/")}>
                                    Launch Sentinel
                                </Button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </ModalDialog>
    );
}
