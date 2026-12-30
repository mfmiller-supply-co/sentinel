import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Home, MoonStar, Plane, Sparkles, Sun } from "lucide-react";
import { api, sentinelQueries, type AutomationDefinition, type Resource } from "../api/client";
import { toast } from "../store/toastStore";
import { generateUuid } from "../utils/uuid";
import { IosSwitch } from "./ui";

interface RecipeSpec {
    key: string;
    title: string;
    summary: string;
    icon: "motion" | "quiet" | "ring" | "away" | "welcome";
    available: boolean;
    unavailableHint?: string;
    build: () => AutomationDefinition[];
}

function RecipeIcon({ kind }: { kind: RecipeSpec["icon"] }) {
    switch (kind) {
        case "motion":
            return <Sun className="h-5 w-5" />;
        case "quiet":
            return <MoonStar className="h-5 w-5" />;
        case "ring":
            return <Bell className="h-5 w-5" />;
        case "away":
            return <Plane className="h-5 w-5" />;
        case "welcome":
            return <Home className="h-5 w-5" />;
    }
}

export function SmartRecipesPanel() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: automations = [] } = useQuery(sentinelQueries.automations());

    const doorbells = useMemo(() => resources.filter((r) => (r.kind as string) === "doorbell"), [resources]);
    const lights = useMemo(
        () => resources.filter((r) => (r.kind as string) === "light" || (r.kind as string) === "floodlight"),
        [resources],
    );
    const lightGroups = useMemo(
        () => resources.filter((r) => (r.kind as string) === "light_group"),
        [resources],
    );
    const thermostats = useMemo(
        () => resources.filter((r) => (r.kind as string) === "thermostat"),
        [resources],
    );

    const porchLight: Resource | undefined =
        lights.find((l) => l.name.toLowerCase().includes("porch")) ??
        lights.find((l) => l.name.toLowerCase().includes("front")) ??
        lights[0];
    const frontDoor: Resource | undefined =
        doorbells.find((d) => d.name.toLowerCase().includes("front")) ?? doorbells[0];
    const alertLamp: Resource | undefined =
        lights.find((l) => !l.name.toLowerCase().includes("porch")) ?? lights[0];
    const lightTargets = lightGroups.length > 0 ? lightGroups : lights;

    const recipes: RecipeSpec[] = useMemo(() => {
        const policy = {
            max_concurrency: 1,
            cooldown_seconds: 30,
            debounce_seconds: 0,
            max_chain_depth: 3,
            on_failure: "continue" as const,
        };

        return [
            {
                key: "recipe:porch-motion-night",
                title: "Nighttime Porch Light",
                summary:
                    frontDoor && porchLight
                        ? `When ${frontDoor.name} sees motion after sunset, turn on ${porchLight.name} and turn it off 10 minutes later.`
                        : "Turn on your porch light automatically on motion after sunset.",
                icon: "motion",
                available: Boolean(frontDoor && porchLight),
                unavailableHint: "Requires a camera/doorbell and a light",
                build: () => {
                    const now = new Date().toISOString();
                    return [
                        {
                            id: generateUuid(),
                            name: "Nighttime Porch Light",
                            description: "recipe:porch-motion-night",
                            enabled: true,
                            triggers: [
                                {
                                    type: "event",
                                    event_type: "motion.detected",
                                    resource_id: frontDoor?.id ?? null,
                                },
                            ],
                            conditions: [{ type: "time_window", start_hhmm: "sunset", end_hhmm: "sunrise" }],
                            actions: [
                                {
                                    type: "invoke_command",
                                    command_name: "light.set_brightness",
                                    resource_id: porchLight?.id ?? null,
                                    input: { brightness: 100 },
                                },
                                { type: "delay", duration_ms: 600_000 },
                                {
                                    type: "invoke_command",
                                    command_name: "switch.set_state",
                                    resource_id: porchLight?.id ?? null,
                                    input: { on: false },
                                },
                            ],
                            policy,
                            created_at: now,
                            updated_at: now,
                        },
                    ];
                },
            },
            {
                key: "recipe:doorbell-quiet-hours",
                title: "Nightly Doorbell Quiet Hours",
                summary:
                    doorbells.length > 0
                        ? `Set all ${doorbells.length} doorbells to Do Not Disturb at 9:30 PM and reset to Welcome at 7:30 AM.`
                        : "Automatically display Do Not Disturb at night and Welcome in the morning.",
                icon: "quiet",
                available: doorbells.length > 0,
                unavailableHint: "Requires a doorbell",
                build: () => {
                    const now = new Date().toISOString();
                    return [
                        {
                            id: generateUuid(),
                            name: "Doorbells · Night Quiet Hours",
                            description: "recipe:doorbell-quiet-hours",
                            enabled: true,
                            triggers: [{ type: "schedule", expression: "local:21:30" }],
                            conditions: [],
                            actions: doorbells.map((d) => ({
                                type: "invoke_command" as const,
                                command_name: "camera.set_lcd_message",
                                resource_id: d.id,
                                input: { message_type: "DO_NOT_DISTURB", duration_minutes: 0 },
                            })),
                            policy,
                            created_at: now,
                            updated_at: now,
                        },
                        {
                            id: generateUuid(),
                            name: "Doorbells · Morning Welcome",
                            description: "recipe:doorbell-quiet-hours",
                            enabled: true,
                            triggers: [{ type: "schedule", expression: "local:07:30" }],
                            conditions: [],
                            actions: doorbells.map((d) => ({
                                type: "invoke_command" as const,
                                command_name: "camera.set_lcd_message",
                                resource_id: d.id,
                                input: { message_type: "RESET", duration_minutes: 0 },
                            })),
                            policy,
                            created_at: now,
                            updated_at: now,
                        },
                    ];
                },
            },
            {
                key: "recipe:doorbell-visual-ring",
                title: "Doorbell Light Cue",
                summary: alertLamp
                    ? `When any doorbell rings, brighten ${alertLamp.name} to 100% so you notice even with headphones on.`
                    : "Brighten a lamp whenever someone rings the doorbell.",
                icon: "ring",
                available: doorbells.length > 0 && Boolean(alertLamp),
                unavailableHint: "Requires a doorbell and a dimmable light",
                build: () => {
                    const now = new Date().toISOString();
                    return [
                        {
                            id: generateUuid(),
                            name: "Doorbell Light Cue",
                            description: "recipe:doorbell-visual-ring",
                            enabled: true,
                            triggers: [{ type: "event", event_type: "doorbell.ring", resource_id: null }],
                            conditions: [],
                            actions: [
                                {
                                    type: "invoke_command",
                                    command_name: "light.set_brightness",
                                    resource_id: alertLamp?.id ?? null,
                                    input: { brightness: 100 },
                                },
                            ],
                            policy,
                            created_at: now,
                            updated_at: now,
                        },
                    ];
                },
            },
            {
                key: "recipe:presence-auto-away",
                title: "Auto Away When Everyone Leaves",
                summary:
                    "Turn off all lights, set thermostats to 64°F, and set doorbells to Leave Package when all phones leave Wi-Fi.",
                icon: "away",
                available: lightTargets.length > 0 || thermostats.length > 0 || doorbells.length > 0,
                build: () => {
                    const now = new Date().toISOString();
                    return [
                        {
                            id: generateUuid(),
                            name: "Auto Away · Everyone Left",
                            description: "recipe:presence-auto-away",
                            enabled: true,
                            triggers: [
                                { type: "event", event_type: "presence.everyone_away", resource_id: null },
                            ],
                            conditions: [],
                            actions: [
                                ...lightTargets.map((l) => ({
                                    type: "invoke_command" as const,
                                    command_name: "switch.set_state",
                                    resource_id: l.id,
                                    input: { on: false },
                                })),
                                ...thermostats.map((t) => ({
                                    type: "invoke_command" as const,
                                    command_name: "climate.set_target_temperature",
                                    resource_id: t.id,
                                    input: { target_temp_f: 64 },
                                })),
                                ...doorbells.map((d) => ({
                                    type: "invoke_command" as const,
                                    command_name: "camera.set_lcd_message",
                                    resource_id: d.id,
                                    input: { message_type: "LEAVE_PACKAGE_AT_DOOR", duration_minutes: 0 },
                                })),
                            ],
                            policy,
                            created_at: now,
                            updated_at: now,
                        },
                    ];
                },
            },
            {
                key: "recipe:presence-welcome-home",
                title: "Welcome Home After Sunset",
                summary:
                    "When the first phone reconnects to Wi-Fi after sunset, turn on porch lights, warm thermostats to 70°F, and reset doorbells.",
                icon: "welcome",
                available: Boolean(porchLight || thermostats.length > 0 || doorbells.length > 0),
                build: () => {
                    const now = new Date().toISOString();
                    return [
                        {
                            id: generateUuid(),
                            name: "Welcome Home · After Sunset",
                            description: "recipe:presence-welcome-home",
                            enabled: true,
                            triggers: [
                                { type: "event", event_type: "presence.someone_home", resource_id: null },
                            ],
                            conditions: [{ type: "time_window", start_hhmm: "sunset", end_hhmm: "sunrise" }],
                            actions: [
                                ...(porchLight
                                    ? [
                                          {
                                              type: "invoke_command" as const,
                                              command_name: "light.set_brightness",
                                              resource_id: porchLight.id,
                                              input: { brightness: 100 },
                                          },
                                      ]
                                    : []),
                                ...thermostats.map((t) => ({
                                    type: "invoke_command" as const,
                                    command_name: "climate.set_target_temperature",
                                    resource_id: t.id,
                                    input: { target_temp_f: 70 },
                                })),
                                ...doorbells.map((d) => ({
                                    type: "invoke_command" as const,
                                    command_name: "camera.set_lcd_message",
                                    resource_id: d.id,
                                    input: { message_type: "RESET", duration_minutes: 0 },
                                })),
                            ],
                            policy,
                            created_at: now,
                            updated_at: now,
                        },
                    ];
                },
            },
            {
                key: "recipe:bedtime-wind-down",
                title: "Bedtime Wind-Down (9:30 PM)",
                summary:
                    "At 9:30 PM, switch exterior/porch lights off and set thermostats to a calm 67°F overnight sleep target.",
                icon: "quiet",
                available: Boolean(porchLight || thermostats.length > 0),
                build: () => {
                    const now = new Date().toISOString();
                    return [
                        {
                            id: generateUuid(),
                            name: "Bedtime Wind-Down · 9:30 PM",
                            description: "recipe:bedtime-wind-down",
                            enabled: true,
                            triggers: [{ type: "schedule", expression: "30 21 * * *" }],
                            conditions: [],
                            actions: [
                                ...(porchLight
                                    ? [
                                          {
                                              type: "invoke_command" as const,
                                              command_name: "switch.set_state",
                                              resource_id: porchLight.id,
                                              input: { on: false },
                                          },
                                      ]
                                    : []),
                                ...thermostats.map((t) => ({
                                    type: "invoke_command" as const,
                                    command_name: "climate.set_target_temperature",
                                    resource_id: t.id,
                                    input: { target_temp_f: 67 },
                                })),
                            ],
                            policy,
                            created_at: now,
                            updated_at: now,
                        },
                    ];
                },
            },
        ];
    }, [alertLamp, doorbells, frontDoor, lightTargets, porchLight, thermostats]);

    const toggleRecipeMut = useMutation({
        mutationFn: async ({ recipe, enable }: { recipe: RecipeSpec; enable: boolean }) => {
            const existing = automations.filter((a) => a.description === recipe.key);
            if (enable) {
                if (existing.length > 0) {
                    await Promise.all(
                        existing.map((a) =>
                            api.saveAutomation({ ...a, enabled: true, updated_at: new Date().toISOString() }),
                        ),
                    );
                } else {
                    const defs = recipe.build();
                    await Promise.all(defs.map((d) => api.saveAutomation(d)));
                }
            } else {
                await Promise.all(
                    existing.map((a) =>
                        api.saveAutomation({ ...a, enabled: false, updated_at: new Date().toISOString() }),
                    ),
                );
            }
        },
        onSuccess: (_res, { recipe, enable }) => {
            toast.ok(enable ? `Enabled "${recipe.title}"` : `Paused "${recipe.title}"`);
            void qc.invalidateQueries({ queryKey: ["automations"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not update recipe"),
    });

    return (
        <section className="space-y-3">
            <div className="flex items-center gap-2 px-1">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    One-Tap Smart Home Recipes
                </h2>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {recipes.map((recipe) => {
                    const installed = automations.filter((a) => a.description === recipe.key);
                    const isEnabled = installed.length > 0 && installed.some((a) => a.enabled);
                    return (
                        <div
                            key={recipe.key}
                            className={`sentinel-surface-card flex items-start justify-between gap-3.5 rounded-[22px] p-4 transition ${
                                isEnabled ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/20" : ""
                            }`}
                        >
                            <div className="flex min-w-0 items-start gap-3">
                                <span
                                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                                        isEnabled
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-subtle)] text-[var(--accent)]"
                                    }`}
                                >
                                    <RecipeIcon kind={recipe.icon} />
                                </span>
                                <div className="min-w-0">
                                    <div className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                                        {recipe.title}
                                    </div>
                                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                                        {recipe.available
                                            ? recipe.summary
                                            : (recipe.unavailableHint ?? recipe.summary)}
                                    </p>
                                </div>
                            </div>

                            <div className="pt-0.5">
                                <IosSwitch
                                    checked={isEnabled}
                                    disabled={!recipe.available || toggleRecipeMut.isPending}
                                    ariaLabel={`Toggle ${recipe.title}`}
                                    onChange={(next) => toggleRecipeMut.mutate({ recipe, enable: next })}
                                />
                            </div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}
