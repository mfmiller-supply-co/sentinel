import { useState } from "react";
import { Badge, Button, MetricStrip, ModalDialog, PageHeader, Section, StatusDot } from "../components/ui";
import { evaluateThemeContrast } from "../theme/themes";
import { useTheme } from "../theme/useTheme";

export function LabPage() {
    const { activeTheme, allThemes, selectTheme } = useTheme();
    const [dialogOpen, setDialogOpen] = useState(false);
    const contrasts = evaluateThemeContrast(activeTheme);

    return (
        <div className="mx-auto max-w-5xl space-y-5">
            <PageHeader
                title="Design & Theme Laboratory (Dev Only)"
                description="Interactive verification surface for Base UI primitives, IDE semantic tokens, WCAG contrast validation, and status badges."
            />

            <Section title="Live IDE Theme Switcher">
                <div className="flex flex-wrap gap-2">
                    {allThemes.slice(0, 10).map((t) => (
                        <Button
                            key={t.id}
                            size="sm"
                            variant={activeTheme.id === t.id ? "primary" : "secondary"}
                            onClick={() => selectTheme(t.id)}
                        >
                            {t.name}
                        </Button>
                    ))}
                    <Badge tone="accent">Active: {activeTheme.name}</Badge>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {contrasts.map((c) => (
                        <div
                            key={c.label}
                            className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                        >
                            <div className="truncate text-[10px] text-[var(--text-muted)]">{c.label}</div>
                            <div className="font-mono font-semibold">
                                {c.ratio}:1 ({c.passesAAA ? "AAA" : c.passesAA ? "AA" : "Low"})
                            </div>
                        </div>
                    ))}
                </div>
            </Section>

            <MetricStrip
                items={[
                    { label: "Default Theme", value: "Gruvbox", hint: "dark medium" },
                    { label: "Built-in Themes", value: allThemes.length, hint: "IDE palettes" },
                    { label: "Queue Bound", value: 128, hint: "frames / client" },
                    { label: "Vault Cipher", value: "AEAD", hint: "ChaCha20-Poly1305" },
                ]}
            />

            <Section title="Primitives & Semantic Badges">
                <div className="flex flex-wrap items-center gap-2">
                    <Button variant="primary">Primary Action</Button>
                    <Button variant="secondary">Secondary</Button>
                    <Button variant="ghost">Ghost</Button>
                    <Button variant="danger" onClick={() => setDialogOpen(true)}>
                        Open Base UI Dialog
                    </Button>
                    <Badge tone="ok">
                        <StatusDot tone="ok" /> Healthy
                    </Badge>
                    <Badge tone="warn">
                        <StatusDot tone="warn" /> Degraded
                    </Badge>
                    <Badge tone="err">
                        <StatusDot tone="err" /> Quarantined
                    </Badge>
                    <Badge tone="info">Apple Home Native</Badge>
                </div>
            </Section>

            <ModalDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                title="Base UI Accessible Dialog"
                description="Verified keyboard Escape dismissal, focus ring tokens, and reduced-motion compliance."
            >
                <div className="flex justify-end">
                    <Button variant="primary" size="sm" onClick={() => setDialogOpen(false)}>
                        Close
                    </Button>
                </div>
            </ModalDialog>
        </div>
    );
}
