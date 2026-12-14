import { Droplets, Fan, Moon, PlugZap, Radio, WashingMachine } from "lucide-react";
import type {
    IntegrationDescriptor,
    IntegrationInstance,
    IntegrationUiSchema,
    Resource,
} from "../../api/client";
import { SchemaConfigForm } from "../SchemaConfigForm";
import { Badge } from "../ui";
import { ConnectedIntegrationBanner } from "./applianceHelpers";

export interface DescriptorSetupCardProps {
    descriptor: IntegrationDescriptor;
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}

export function descriptorCategory(desc: IntegrationDescriptor): string {
    const ui = desc.ui_schema as IntegrationUiSchema | undefined;
    return typeof ui?.category === "string" ? ui.category : "other";
}

function DescriptorIcon({
    descriptor,
    className,
}: {
    descriptor: IntegrationDescriptor;
    className?: string;
}) {
    const cat = descriptorCategory(descriptor);
    const caps = new Set(descriptor.supported_capabilities.map((c) => String(c)));
    if (cat === "sleep" || caps.has("sound_machine")) return <Moon className={className} />;
    if (cat === "climate" || caps.has("air_quality_sensing")) return <Fan className={className} />;
    if (caps.has("humidity_sensing")) return <Droplets className={className} />;
    if (cat === "bridge") return <Radio className={className} />;
    if (caps.has("energy_monitoring") && !caps.has("appliance_control")) {
        return <PlugZap className={className} />;
    }
    return <WashingMachine className={className} />;
}

function localityLabel(locality: IntegrationDescriptor["execution_locality"]): string {
    switch (locality) {
        case "fully_local":
            return "Local";
        case "local_preferred_cloud_optional":
            return "Hybrid";
        case "cloud_required":
            return "Cloud";
        default:
            return String(locality);
    }
}

export function SchemaIntegrationSetupCard({
    descriptor,
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: DescriptorSetupCardProps) {
    const isLocal = descriptor.execution_locality === "fully_local";

    return (
        <div className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div>
                <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                            <DescriptorIcon descriptor={descriptor} className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                            <h3 className="truncate text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                {descriptor.display_name}
                            </h3>
                            <p className="line-clamp-2 text-[11.5px] text-[var(--text-muted)]">
                                {descriptor.description}
                            </p>
                        </div>
                    </div>
                    <Badge tone={instance ? "ok" : isLocal ? "accent" : "info"}>
                        {instance ? "Connected" : localityLabel(descriptor.execution_locality)}
                    </Badge>
                </div>

                {instance ? (
                    <div className="mt-4">
                        <ConnectedIntegrationBanner
                            instance={instance}
                            resourceCount={resourceCount}
                            onRestart={onRestart}
                            onDelete={onDelete}
                            restarting={restarting}
                            deleting={deleting}
                        />
                    </div>
                ) : (
                    <div className="mt-3.5">
                        <SchemaConfigForm descriptor={descriptor} onConnected={() => onConnected()} />
                    </div>
                )}
            </div>
        </div>
    );
}

export interface CategorySetupListProps {
    descriptors: IntegrationDescriptor[];
    instances: IntegrationInstance[];
    resources: Resource[];
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}

export function CloudApplianceSetupCards({
    descriptors,
    instances,
    resources,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: CategorySetupListProps) {
    const cloudDescriptors = descriptors.filter(
        (d) => descriptorCategory(d) === "appliance" && d.execution_locality === "cloud_required",
    );

    if (cloudDescriptors.length === 0) return null;

    return (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {cloudDescriptors.map((desc) => {
                const inst = instances.find((i) => i.provider_key === desc.provider_key) ?? null;
                const count = inst
                    ? resources.filter((r) => r.integration_instance_id === inst.id).length
                    : 0;
                return (
                    <SchemaIntegrationSetupCard
                        key={desc.provider_key}
                        descriptor={desc}
                        instance={inst}
                        resourceCount={count}
                        onConnected={onConnected}
                        onRestart={onRestart}
                        onDelete={onDelete}
                        restarting={restarting}
                        deleting={deleting}
                    />
                );
            })}
        </div>
    );
}
