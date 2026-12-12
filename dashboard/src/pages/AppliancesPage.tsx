import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Plug, Plus, RefreshCw } from "lucide-react";
import { api, sentinelQueries, type IntegrationInstance, type Resource } from "../api/client";
import { AppliancesSection, SmartPlugsSection } from "../components/appliances/ApplianceDeviceCards";
import { asBool, asNum, asState, providerStatusTone } from "../components/appliances/applianceHelpers";
import {
    BoschHomeConnectSetupCard,
    LgThinQSetupCard,
    SmartLifeSetupCard,
} from "../components/appliances/CloudApplianceSetupCards";
import {
    BlueairSetupCard,
    FrigidaireSetupCard,
    HatchSetupCard,
    HomeAssistantSetupCard,
} from "../components/appliances/LocalAndSleepSetupCards";
import { DeviceAssignmentModal } from "../components/DeviceAssignmentEditor";
import { DeviceSchedulePanel } from "../components/DeviceSchedulePanel";
import {
    EvVehicleControlCard,
    EvVehicleSetupCard,
    GarageDoorControlCard,
    LockControlCard,
    LocksGarageSetupCard,
    MediaHubSetupCard,
    MediaPlayerControlCard,
    MqttBridgeSetupCard,
    SafetySensorCard,
} from "../components/UniversalHardwareCards";
import { ModalDialog, StatusDot } from "../components/ui";
import { toast } from "../store/toastStore";

type BrandKey =
    | "hatch_rest"
    | "mqtt_bridge"
    | "media_hub"
    | "locks_garage"
    | "ev_vehicle"
    | "blueair"
    | "frigidaire"
    | "tuya_smart_life"
    | "lg_thinq"
    | "bosch_home_connect"
    | "home_assistant";

const BRAND_CATALOG: Array<{ key: BrandKey; label: string; subtitle: string }> = [
    { key: "hatch_rest", label: "Hatch", subtitle: "Sound machines & nightlights" },
    { key: "mqtt_bridge", label: "MQTT / Zigbee", subtitle: "Zigbee2MQTT, leak & sensors" },
    { key: "media_hub", label: "Sonos & Plex", subtitle: "Whole-home media & TV" },
    { key: "locks_garage", label: "Locks & Garage", subtitle: "Ratgdo, OpenGarage & locks" },
    { key: "ev_vehicle", label: "EV / Tesla", subtitle: "Battery, climate & charging" },
    { key: "blueair", label: "Blueair", subtitle: "Air purifiers" },
    { key: "frigidaire", label: "Frigidaire", subtitle: "Dehumidifiers & ACs" },
    { key: "tuya_smart_life", label: "Smart Life", subtitle: "Smart plugs" },
    { key: "lg_thinq", label: "LG ThinQ", subtitle: "Washer, dryer & fridge" },
    { key: "bosch_home_connect", label: "Bosch", subtitle: "Dishwasher" },
    { key: "home_assistant", label: "Home Assistant", subtitle: "Bridge" },
];

export function AppliancesPage() {
    const qc = useQueryClient();
    const { data: resources = [], isFetching: resourcesFetching } = useQuery(sentinelQueries.resources());
    const { data: integrations = [] } = useQuery({
        queryKey: ["integrations"],
        queryFn: api.listIntegrations,
    });
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: householdMembers = [] } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
        staleTime: 30_000,
    });
    const [pendingCmdId, setPendingCmdId] = useState<string | null>(null);
    const [showSchedules, setShowSchedules] = useState(false);
    const [addSheetOpen, setAddSheetOpen] = useState(false);
    const [selectedBrand, setSelectedBrand] = useState<BrandKey>("hatch_rest");
    const [assigningDevice, setAssigningDevice] = useState<Resource | null>(null);

    const outlets = resources.filter(
        (r) => (r.kind as string) === "outlet" || (r.kind as string) === "switch",
    );
    const outletIds = new Set(outlets.map((o) => o.id));
    const plugScheduleCount = automations.filter(
        (a) =>
            a.triggers.some((t) => t.type === "schedule") &&
            a.actions.some(
                (act) =>
                    act.type === "invoke_command" &&
                    act.resource_id !== null &&
                    act.resource_id !== undefined &&
                    outletIds.has(act.resource_id),
            ),
    ).length;
    const appliances = resources.filter((r) => (r.kind as string) === "appliance");
    const locks = resources.filter((r) => (r.kind as string) === "lock");
    const garageDoors = resources.filter((r) => (r.kind as string) === "garage_door");
    const mediaPlayers = resources.filter((r) => (r.kind as string) === "media_player");
    const vehicles = resources.filter((r) => (r.kind as string) === "vehicle");
    const safetySensors = resources.filter((r) => {
        if ((r.kind as string) !== "sensor") return false;
        const st = asState(r);
        return (
            r.capabilities.some(
                (c) => (c.kind as string) === "leak_sensing" || (c.kind as string) === "contact_sensing",
            ) ||
            typeof st.water_detected === "boolean" ||
            typeof st.leak === "boolean" ||
            typeof st.contact_open === "boolean"
        );
    });

    const onOutlets = outlets.filter((o) => asBool(asState(o).on) === true);
    const totalWatts = outlets.reduce((sum, o) => sum + (asNum(asState(o).power_watts) ?? 0), 0);

    const hatchInstance = integrations.find((i) => i.provider_key === "hatch_rest") ?? null;
    const mqttInstance = integrations.find((i) => i.provider_key === "mqtt_bridge") ?? null;
    const mediaInstance = integrations.find((i) => i.provider_key === "media_hub") ?? null;
    const locksInstance = integrations.find((i) => i.provider_key === "locks_garage") ?? null;
    const evInstance = integrations.find((i) => i.provider_key === "ev_vehicle") ?? null;
    const lgInstance = integrations.find((i) => i.provider_key === "lg_thinq") ?? null;
    const boschInstance = integrations.find((i) => i.provider_key === "bosch_home_connect") ?? null;
    const tuyaInstance = integrations.find((i) => i.provider_key === "tuya_smart_life") ?? null;
    const haInstance = integrations.find((i) => i.provider_key === "home_assistant") ?? null;
    const blueairInstance = integrations.find((i) => i.provider_key === "blueair") ?? null;
    const frigidaireInstance = integrations.find((i) => i.provider_key === "frigidaire") ?? null;

    const instanceByBrand: Record<BrandKey, IntegrationInstance | null> = {
        hatch_rest: hatchInstance,
        mqtt_bridge: mqttInstance,
        media_hub: mediaInstance,
        locks_garage: locksInstance,
        ev_vehicle: evInstance,
        blueair: blueairInstance,
        frigidaire: frigidaireInstance,
        tuya_smart_life: tuyaInstance,
        lg_thinq: lgInstance,
        bosch_home_connect: boschInstance,
        home_assistant: haInstance,
    };

    const countForInstance = (inst: IntegrationInstance | null) =>
        inst ? resources.filter((r) => r.integration_instance_id === inst.id).length : 0;

    const connectedBrands = BRAND_CATALOG.filter((b) => instanceByBrand[b.key] !== null);

    const openBrandSheet = (brand: BrandKey) => {
        setSelectedBrand(brand);
        setAddSheetOpen(true);
    };

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onMutate: async (req) => {
            setPendingCmdId(req.resource_id ?? null);
            if (!req.resource_id) return undefined;
            await qc.cancelQueries({ queryKey: ["resources"] });
            const previous = qc.getQueryData<Resource[]>(["resources"]);
            const input = (req.input ?? {}) as Record<string, unknown>;
            if (req.command_name === "switch.set_state" && typeof input.on === "boolean") {
                qc.setQueryData<Resource[]>(["resources"], (old) =>
                    old?.map((r) =>
                        r.id === req.resource_id ? { ...r, state: { ...asState(r), on: input.on } } : r,
                    ),
                );
            }
            return { previous };
        },
        onSuccess: (_res, req) => {
            setPendingCmdId(null);
            const target = resources.find((r) => r.id === req.resource_id);
            if (target) {
                toast.ok(`Updated ${target.name}`);
            }
        },
        onError: (err, _req, ctx) => {
            setPendingCmdId(null);
            if (ctx?.previous) {
                qc.setQueryData(["resources"], ctx.previous);
            }
            toast.err(err instanceof Error ? err.message : "Command failed");
        },
        onSettled: () => void qc.invalidateQueries({ queryKey: ["resources"] }),
    });

    const restartMut = useMutation({
        mutationFn: api.restartIntegration,
        onSuccess: () => {
            toast.ok("Synced");
            void qc.invalidateQueries({ queryKey: ["integrations"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteIntegration,
        onSuccess: () => {
            toast.ok("Disconnected");
            void qc.invalidateQueries({ queryKey: ["integrations"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    const handleAllPlugsOff = () => {
        for (const o of onOutlets) {
            cmdMut.mutate({
                command_name: "switch.set_state",
                resource_id: o.id,
                input: { on: false },
            });
        }
    };

    const handleRefresh = () => {
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["integrations"] });
    };

    const handleConnected = () => {
        handleRefresh();
        setAddSheetOpen(false);
    };

    const summaryParts: string[] = [];
    if (outlets.length > 0) summaryParts.push(`${onOutlets.length} of ${outlets.length} plugs on`);
    if (totalWatts > 0) summaryParts.push(`${totalWatts.toFixed(0)} W`);
    if (appliances.length > 0) {
        summaryParts.push(`${appliances.length} ${appliances.length === 1 ? "appliance" : "appliances"}`);
    }
    if (locks.length + garageDoors.length > 0) {
        summaryParts.push(`${locks.length + garageDoors.length} locks/garage`);
    }
    if (mediaPlayers.length > 0) {
        summaryParts.push(`${mediaPlayers.length} media`);
    }
    if (vehicles.length > 0) {
        summaryParts.push(`${vehicles.length} EV`);
    }
    if (safetySensors.length > 0) {
        summaryParts.push(`${safetySensors.length} safety sensors`);
    }

    const totalDevicesCount =
        outlets.length +
        appliances.length +
        locks.length +
        garageDoors.length +
        mediaPlayers.length +
        vehicles.length +
        safetySensors.length;

    return (
        <div className="w-full space-y-5 pb-24 md:pb-8">
            {/* Clean Native Header Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 md:mb-6">
                <div className="min-w-0">
                    <h1 className="hidden text-[24px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                        Devices
                    </h1>
                    {summaryParts.length > 0 && (
                        <p className="text-[13px] text-[var(--text-muted)] md:mt-0.5">
                            {summaryParts.join(" · ")}
                        </p>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {outlets.length > 0 && (
                        <button
                            type="button"
                            onClick={() => setShowSchedules((v) => !v)}
                            className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition active:scale-[0.97] ${
                                showSchedules
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            }`}
                        >
                            <Clock className="h-3.5 w-3.5" />
                            Timers{plugScheduleCount > 0 ? ` (${plugScheduleCount})` : ""}
                        </button>
                    )}
                    {onOutlets.length > 0 && (
                        <button
                            type="button"
                            onClick={handleAllPlugsOff}
                            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3.5 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                        >
                            All Off
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={handleRefresh}
                        aria-label="Refresh devices"
                        className="flex h-[38px] w-[38px] cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.96]"
                    >
                        <RefreshCw className={`h-4 w-4 ${resourcesFetching ? "animate-spin" : ""}`} />
                    </button>
                    <button
                        type="button"
                        onClick={() => setAddSheetOpen(true)}
                        className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-[0.97]"
                    >
                        <Plus className="h-4 w-4" />
                        Add
                    </button>
                </div>
            </div>

            {showSchedules && outlets.length > 0 && <DeviceSchedulePanel domain="plugs" targets={outlets} />}

            {/* Empty State when no devices are connected */}
            {totalDevicesCount === 0 && (
                <div className="sentinel-surface-card flex flex-col items-center rounded-[24px] px-6 py-10 text-center">
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Plug className="h-7 w-7" />
                    </div>
                    <h2 className="mt-4 text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
                        No devices yet
                    </h2>
                    <p className="mt-1 max-w-sm text-[13.5px] leading-relaxed text-[var(--text-muted)]">
                        Connect your air purifiers, dehumidifiers, smart plugs, or appliances.
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {BRAND_CATALOG.map((brand) => (
                            <button
                                key={brand.key}
                                type="button"
                                onClick={() => openBrandSheet(brand.key)}
                                className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                            >
                                <Plus className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {brand.label}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Smart Plugs */}
            <SmartPlugsSection
                outlets={outlets}
                pendingCmdId={pendingCmdId}
                cmdPending={cmdMut.isPending}
                onCommand={(req) => cmdMut.mutate(req)}
            />

            {/* Appliances (Air Purifiers, Dehumidifiers, Washers, Dishwashers) */}
            <AppliancesSection
                appliances={appliances}
                householdMembers={householdMembers}
                pendingCmdId={pendingCmdId}
                cmdPending={cmdMut.isPending}
                onCommand={(req) => cmdMut.mutate(req)}
                onAssignDevice={setAssigningDevice}
            />

            {/* Smart Locks & Garage Doors */}
            {(locks.length > 0 || garageDoors.length > 0) && (
                <section className="space-y-3">
                    <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                        Smart Locks &amp; Garage Doors
                    </h2>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {locks.map((lockRes) => (
                            <LockControlCard key={lockRes.id} resource={lockRes} onRefresh={handleRefresh} />
                        ))}
                        {garageDoors.map((gdRes) => (
                            <GarageDoorControlCard
                                key={gdRes.id}
                                resource={gdRes}
                                onRefresh={handleRefresh}
                            />
                        ))}
                    </div>
                </section>
            )}

            {/* Whole-Home Media Players */}
            {mediaPlayers.length > 0 && (
                <section className="space-y-3">
                    <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                        Whole-Home Media
                    </h2>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {mediaPlayers.map((mp) => (
                            <MediaPlayerControlCard
                                key={mp.id}
                                resource={mp}
                                busy={pendingCmdId === mp.id && cmdMut.isPending}
                                onCommand={(command_name, input) =>
                                    cmdMut.mutate({ command_name, resource_id: mp.id, input })
                                }
                            />
                        ))}
                    </div>
                </section>
            )}

            {/* Connected EVs / Vehicles */}
            {vehicles.length > 0 && (
                <section className="space-y-3">
                    <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                        Connected Vehicles
                    </h2>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {vehicles.map((veh) => (
                            <EvVehicleControlCard
                                key={veh.id}
                                resource={veh}
                                busy={pendingCmdId === veh.id && cmdMut.isPending}
                                onCommand={(command_name, input) =>
                                    cmdMut.mutate({ command_name, resource_id: veh.id, input })
                                }
                            />
                        ))}
                    </div>
                </section>
            )}

            {/* MQTT Leak & Contact Safety Sensors */}
            {safetySensors.length > 0 && (
                <section className="space-y-3">
                    <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                        Leak &amp; Contact Sensors
                    </h2>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {safetySensors.map((sensor) => (
                            <SafetySensorCard key={sensor.id} resource={sensor} />
                        ))}
                    </div>
                </section>
            )}

            {/* Quiet Connected Accounts Strip (tap any to sync or disconnect) */}
            {connectedBrands.length > 0 && (
                <section className="space-y-2 pt-1">
                    <h2 className="px-1 text-[12px] font-semibold text-[var(--text-muted)]">
                        Connected Accounts
                    </h2>
                    <div className="flex flex-wrap gap-2">
                        {connectedBrands.map((brand) => {
                            const inst = instanceByBrand[brand.key];
                            if (!inst) return null;
                            const count = countForInstance(inst);
                            return (
                                <button
                                    key={brand.key}
                                    type="button"
                                    onClick={() => openBrandSheet(brand.key)}
                                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 rounded-full bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] shadow-sm ring-1 ring-[var(--border-subtle)]/70 transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                                >
                                    <StatusDot tone={providerStatusTone(inst)} />
                                    <span>{brand.label}</span>
                                    <span className="text-[11.5px] text-[var(--text-muted)]">{count}</span>
                                </button>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Add / Manage Account Bottom Sheet */}
            <ModalDialog
                open={addSheetOpen}
                onOpenChange={setAddSheetOpen}
                title="Add Device"
                description="Choose a brand to connect or manage."
                size="md"
            >
                <div className="space-y-4">
                    <div className="flex flex-wrap gap-1.5">
                        {BRAND_CATALOG.map((brand) => {
                            const active = selectedBrand === brand.key;
                            const connected = instanceByBrand[brand.key] !== null;
                            return (
                                <button
                                    key={brand.key}
                                    type="button"
                                    onClick={() => setSelectedBrand(brand.key)}
                                    className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition active:scale-[0.97] ${
                                        active
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {connected && (
                                        <span
                                            className={`h-1.5 w-1.5 rounded-full ${
                                                active ? "bg-[var(--accent-fg)]" : "bg-[var(--status-ok)]"
                                            }`}
                                        />
                                    )}
                                    {brand.label}
                                </button>
                            );
                        })}
                    </div>

                    {selectedBrand === "hatch_rest" && (
                        <HatchSetupCard
                            instance={hatchInstance}
                            resourceCount={countForInstance(hatchInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "mqtt_bridge" && (
                        <MqttBridgeSetupCard
                            instance={mqttInstance}
                            resourceCount={countForInstance(mqttInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "media_hub" && (
                        <MediaHubSetupCard
                            instance={mediaInstance}
                            resourceCount={countForInstance(mediaInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "locks_garage" && (
                        <LocksGarageSetupCard
                            instance={locksInstance}
                            resourceCount={countForInstance(locksInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "ev_vehicle" && (
                        <EvVehicleSetupCard
                            instance={evInstance}
                            resourceCount={countForInstance(evInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "blueair" && (
                        <BlueairSetupCard
                            instance={blueairInstance}
                            resourceCount={countForInstance(blueairInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "frigidaire" && (
                        <FrigidaireSetupCard
                            instance={frigidaireInstance}
                            resourceCount={countForInstance(frigidaireInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "tuya_smart_life" && (
                        <SmartLifeSetupCard
                            instance={tuyaInstance}
                            resourceCount={countForInstance(tuyaInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "lg_thinq" && (
                        <LgThinQSetupCard
                            instance={lgInstance}
                            resourceCount={countForInstance(lgInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "bosch_home_connect" && (
                        <BoschHomeConnectSetupCard
                            instance={boschInstance}
                            resourceCount={countForInstance(boschInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "home_assistant" && (
                        <HomeAssistantSetupCard
                            instance={haInstance}
                            resourceCount={countForInstance(haInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                </div>
            </ModalDialog>

            <DeviceAssignmentModal resource={assigningDevice} onClose={() => setAssigningDevice(null)} />
        </div>
    );
}
