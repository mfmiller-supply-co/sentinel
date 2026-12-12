import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    Loader2,
    Save,
    Sparkles,
    Wand2,
    Workflow,
    X,
} from "lucide-react";
import {
    api,
    type AutomationDefinition,
    type CompiledAutomationResponse,
    type Resource,
} from "../../api/client";
import { Badge, Button } from "../ui";
import { describeAction, describeCondition, describeTrigger } from "./flowModel";

const EXAMPLE_PROMPTS = [
    "When a person is detected on the front camera after sunset, set the porch light to red for 10 minutes",
    "Every night at 11:30pm turn off porch lights",
    "At sunset turn on patio string lights",
    "When humidity goes above 62%, turn on dehumidifier",
] as const;

export function NaturalLanguageRuleBar({
    resources,
    initialPrompt = "",
    onOpenInStudio,
    onSaveDirect,
    saving = false,
}: {
    resources: Resource[];
    initialPrompt?: string;
    onOpenInStudio: (def: AutomationDefinition) => void;
    onSaveDirect: (def: AutomationDefinition) => void;
    saving?: boolean;
}) {
    const [prompt, setPrompt] = useState(initialPrompt);
    const [compiled, setCompiled] = useState<CompiledAutomationResponse | null>(null);
    const autoCompiledRef = useRef(false);

    const compileMut = useMutation({
        mutationFn: (text: string) => api.compileNaturalLanguageAutomation(text),
        onSuccess: (res) => {
            setCompiled(res);
        },
    });

    // If navigated here from a Proactive Insight with ?prompt=..., auto-compile once
    useEffect(() => {
        if (initialPrompt.trim() && !autoCompiledRef.current) {
            autoCompiledRef.current = true;
            compileMut.mutate(initialPrompt.trim());
        }
    }, [initialPrompt, compileMut]);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = prompt.trim();
        if (!trimmed || compileMut.isPending) return;
        compileMut.mutate(trimmed);
    };

    return (
        <section
            aria-label="Natural language automation builder"
            className="sentinel-surface-card space-y-3 rounded-[22px] border border-[var(--accent)]/25 p-4 sm:p-5"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Wand2 className="h-4 w-4" />
                    </span>
                    <div>
                        <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                            Describe an Automation in Plain English
                        </h2>
                        <p className="text-[11.5px] text-[var(--text-muted)]">
                            Compiles into a validated Flow Studio rule with dry-run preview (works locally or
                            with Sentinel AI).
                        </p>
                    </div>
                </div>
                {compiled && (
                    <button
                        type="button"
                        onClick={() => setCompiled(null)}
                        aria-label="Clear compiled preview"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
                <input
                    type="text"
                    aria-label="Describe a smart home automation"
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder='e.g. "When a person is detected after sunset, set the porch light red for 10 minutes"'
                    className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={!prompt.trim() || compileMut.isPending}
                    className="h-10 shrink-0 px-4"
                >
                    {compileMut.isPending ? (
                        <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Compiling…
                        </>
                    ) : (
                        <>
                            <Sparkles className="h-3.5 w-3.5" />
                            Build Flow
                        </>
                    )}
                </Button>
            </form>

            {/* One-tap example chips */}
            {!compiled && (
                <div className="flex flex-wrap gap-1.5">
                    {EXAMPLE_PROMPTS.map((ex) => (
                        <button
                            key={ex}
                            type="button"
                            onClick={() => {
                                setPrompt(ex);
                                compileMut.mutate(ex);
                            }}
                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            {ex}
                        </button>
                    ))}
                </div>
            )}

            {compileMut.isError && (
                <div className="flex items-center gap-2 rounded-xl border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                        {compileMut.error instanceof Error
                            ? compileMut.error.message
                            : "Could not compile automation"}
                    </span>
                </div>
            )}

            {/* Compiled Dry-Run Preview Card */}
            {compiled && (
                <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                    {compiled.definition.name}
                                </span>
                                <Badge tone={compiled.dry_run.valid ? "ok" : "warn"}>
                                    {compiled.dry_run.valid ? (
                                        <span className="inline-flex items-center gap-1">
                                            <CheckCircle2 className="h-3 w-3" />
                                            Dry-Run Valid
                                        </span>
                                    ) : (
                                        "Needs Review"
                                    )}
                                </Badge>
                                <Badge tone="neutral">
                                    {compiled.engine_used === "ai" ? "Sentinel AI" : "Local Compiler"}
                                </Badge>
                            </div>
                            <p className="text-xs text-[var(--text-secondary)]">{compiled.explanation}</p>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    onOpenInStudio(compiled.definition);
                                    setCompiled(null);
                                }}
                            >
                                <Workflow className="h-3.5 w-3.5" />
                                Open in Flow Studio
                            </Button>
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={saving}
                                onClick={() => {
                                    onSaveDirect(compiled.definition);
                                    setCompiled(null);
                                    setPrompt("");
                                }}
                            >
                                <Save className="h-3.5 w-3.5" />
                                Save &amp; Enable
                            </Button>
                        </div>
                    </div>

                    {/* Visual Trigger -> Conditions -> Actions Pill Chain */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {compiled.definition.triggers.map((t, i) => {
                            const desc = describeTrigger(t, resources);
                            return (
                                <span
                                    key={`t-${i}`}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--status-info)]/35 bg-[var(--status-info-bg)] px-2 py-1 font-medium text-[var(--status-info)]"
                                >
                                    <span className="uppercase opacity-75">When</span>
                                    <span>{desc.title}</span>
                                </span>
                            );
                        })}
                        {compiled.definition.conditions.length > 0 && (
                            <ArrowRight className="h-3 w-3 text-[var(--text-muted)]" />
                        )}
                        {compiled.definition.conditions.map((c, i) => {
                            const desc = describeCondition(c, resources);
                            return (
                                <span
                                    key={`c-${i}`}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] px-2 py-1 font-medium text-[var(--status-warn)]"
                                >
                                    <span className="uppercase opacity-75">If</span>
                                    <span>{desc.title}</span>
                                </span>
                            );
                        })}
                        <ArrowRight className="h-3 w-3 text-[var(--text-muted)]" />
                        {compiled.definition.actions.map((a, i) => {
                            const desc = describeAction(a, resources);
                            return (
                                <span
                                    key={`a-${i}`}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] px-2 py-1 font-medium text-[var(--status-ok)]"
                                >
                                    <span className="uppercase opacity-75">Then</span>
                                    <span>{desc.title}</span>
                                </span>
                            );
                        })}
                    </div>

                    {compiled.warnings.length > 0 && (
                        <ul className="space-y-0.5 text-[11px] text-[var(--status-warn)]">
                            {compiled.warnings.map((w, idx) => (
                                <li key={idx}>• {w}</li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </section>
    );
}
