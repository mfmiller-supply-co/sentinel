import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Plug, Plus, RefreshCw } from "lucide-react";
import {
    api,
    sentinelQueries,
    type IntegrationDescriptor,
    type IntegrationInstance,
    type Resource,
} from "../api/client";
import { AppliancesSection, SmartPlugsSection } from "../components/appliances/ApplianceDeviceCards";
import { asBool, asNum, asState, providerStatusTone } from "../components/appliances/applianceHelpers";
import {
    descriptorCategory,
    SchemaIntegrationSetupCard,
} from "../components/appliances/CloudApplianceSetupCards";
import { DeviceAssignmentModal } from "../components/DeviceAssignmentEditor";
import { DeviceSchedulePanel } from "../components/DeviceSchedulePanel";
import {
    EvVehicleControlCard,
    GarageDoorControlCard,
    LockControlCard,
    MediaPlayerControlCard,
    SafetySensorCard,
} from "../components/UniversalHardwareCards";
import { ModalDialog, StatusDot } from "../components/ui";
import { toast } from "../store/toastStore";

const DEVICE_CATALOG_CAPABILITIES = new Set([
    "appliance_control",
    "sound_machine",
    "lock_control",
    "cover_control",
    "media_playback",
    "vehicle_control",
]);

function isDeviceSetupDescriptor(desc: IntegrationDescriptor): boolean {
    const cat = descriptorCategory(desc);
    if (cat === "appliance" || cat === "sleep" || cat === "bridge") {
        return true;
    }
    return desc.supported_capabilities.some((c) => DEVICE_CATALOG_CAPABILITIES.has(String(c)));
}

export function AppliancesPage() {
    const qc = useQueryClient();
    const { data: resources = [], isFetching: resourcesFetching } = useQuery(sentinelQueries.resources());
    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
    });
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
    const [selectedProviderKey, setSelectedProviderKey] = useState<string>("");
    const [assigningDevice, setAssigningDevice] = useState<Resource | null>(null);

    const deviceDescriptors = useMemo(() => descriptors.filter(isDeviceSetupDescriptor), [descriptors]);

    const activeProviderKey = useMemo(() => {
        if (selectedProviderKey && deviceDescriptors.some((d) => d.provider_key === selectedProviderKey)) {
            return selectedProviderKey;
        }
        return deviceDescriptors[0]?.provider_key ?? "";
    }, [deviceDescriptors, selectedProviderKey]);

    const activeDescriptor = useMemo(
        () => deviceDescriptors.find((d) => d.provider_key === activeProviderKey) ?? null,
        [activeProviderKey, deviceDescriptors],
    );

    const instanceByProvider = useMemo(() => {
        const map = new Map<string, IntegrationInstance>();
        for (const inst of integrations) {
            if (!map.has(inst.provider_key)) {
                map.set(inst.provider_key, inst);
            }
        }
        return map;
    }, [integrations]);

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
    const totalWatts = outlets.reduce(
        (sum, o) => sum + (asNum(asState(o).power_w) ?? asNum(asState(o).power_watts) ?? 0),
        0,
    );

    const countForInstance = (inst: IntegrationInstance | null) =>
        inst ? resources.filter((r) => r.integration_instance_id === inst.id).length : 0;

    const connectedDescriptors = deviceDescriptors.filter((d) => instanceByProvider.has(d.provider_key));

    const openProviderSheet = (providerKey: string) => {
        setSelectedProviderKey(providerKey);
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
        <div className="w-full min-w-0 space-y-5 pb-24 md:pb-8">
            {/* Clean Native Header Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 md:mb-6">
                <div className="min-w-0">
                    <h1 className="hidden text-[24px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                        Devices
                    </h1>
                    {summaryParts.length > 0 && (
                        <p className="text-[13px] tabular-nums text-[var(--text-muted)] md:mt-0.5">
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
                        Connect your air purifiers, dehumidifiers, sound machines, smart plugs, or appliances.
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {deviceDescriptors.map((desc) => (
                            <button
                                key={desc.provider_key}
                                type="button"
                                onClick={() => openProviderSheet(desc.provider_key)}
                                className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                            >
                                <Plus className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {desc.display_name}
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

            {/* Appliances (Air Purifiers, Dehumidifiers, Sound Machines, Washers, Dishwashers) */}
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

            {/* Leak & Contact Safety Sensors */}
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
            {connectedDescriptors.length > 0 && (
                <section className="space-y-2 pt-1">
                    <h2 className="px-1 text-[12px] font-semibold text-[var(--text-muted)]">
                        Connected Accounts
                    </h2>
                    <div className="flex flex-wrap gap-2">
                        {connectedDescriptors.map((desc) => {
                            const inst = instanceByProvider.get(desc.provider_key) ?? null;
                            if (!inst) return null;
                            const count = countForInstance(inst);
                            return (
                                <button
                                    key={desc.provider_key}
                                    type="button"
                                    onClick={() => openProviderSheet(desc.provider_key)}
                                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 rounded-full bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] shadow-sm ring-1 ring-[var(--border-subtle)]/70 transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                                >
                                    <StatusDot tone={providerStatusTone(inst)} />
                                    <span>{desc.display_name}</span>
                                    <span className="text-[11.5px] tabular-nums text-[var(--text-muted)]">
                                        {count}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Schema-Driven Add / Manage Device Sheet */}
            <ModalDialog
                open={addSheetOpen}
                onOpenChange={setAddSheetOpen}
                title="Add Device"
                description="Choose an integration to connect or manage."
                size="md"
            >
                <div className="space-y-4">
                    <div className="flex flex-wrap gap-1.5">
                        {deviceDescriptors.map((desc) => {
                            const active = activeProviderKey === desc.provider_key;
                            const connected = instanceByProvider.has(desc.provider_key);
                            return (
                                <button
                                    key={desc.provider_key}
                                    type="button"
                                    onClick={() => setSelectedProviderKey(desc.provider_key)}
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
                                    {desc.display_name}
                                </button>
                            );
                        })}
                    </div>

                    {activeDescriptor && (
                        <SchemaIntegrationSetupCard
                            key={activeDescriptor.provider_key}
                            descriptor={activeDescriptor}
                            instance={instanceByProvider.get(activeDescriptor.provider_key) ?? null}
                            resourceCount={countForInstance(
                                instanceByProvider.get(activeDescriptor.provider_key) ?? null,
                            )}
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
