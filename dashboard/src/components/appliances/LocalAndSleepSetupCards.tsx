import {
    descriptorCategory,
    SchemaIntegrationSetupCard,
    type CategorySetupListProps,
} from "./CloudApplianceSetupCards";

export function LocalAndSleepSetupCards({
    descriptors,
    instances,
    resources,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: CategorySetupListProps) {
    const localAndSleepDescriptors = descriptors.filter((d) => {
        const cat = descriptorCategory(d);
        const isSleepOrLocalAppliance =
            cat === "sleep" ||
            ((cat === "appliance" || cat === "climate" || cat === "bridge") &&
                d.execution_locality !== "cloud_required");
        return isSleepOrLocalAppliance;
    });

    if (localAndSleepDescriptors.length === 0) return null;

    return (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {localAndSleepDescriptors.map((desc) => {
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
