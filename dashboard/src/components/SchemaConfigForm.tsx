import { useMemo, useState } from "react";
import { Field } from "@base-ui/react/field";
import { Input } from "@base-ui/react/input";
import { Switch } from "@base-ui/react/switch";
import { Tabs } from "@base-ui/react/tabs";
import { useForm } from "@tanstack/react-form";
import { CheckCircle2, Eye, EyeOff, KeyRound, Plus, QrCode, Radar, Radio, Trash2, Wifi } from "lucide-react";
import {
    api,
    type IntegrationDescriptor,
    type IntegrationInstance,
    type IntegrationUiSchema,
    type SetupFlowDescriptor,
    type UiFieldSchema,
} from "../api/client";
import { Button } from "./ui";

type JsonObject = Record<string, unknown>;

interface JsonSchemaProperty {
    type?: string | string[];
    title?: string;
    description?: string;
    default?: unknown;
    enum?: unknown[];
    format?: string;
    minimum?: number;
    maximum?: number;
    minLength?: number;
    maxLength?: number;
    items?: JsonSchemaProperty & {
        required?: string[];
        properties?: Record<string, JsonSchemaProperty>;
    };
    properties?: Record<string, JsonSchemaProperty>;
    required?: string[];
}

interface NormalizedField {
    key: string;
    label: string;
    widget: string;
    required: boolean;
    placeholder?: string;
    help?: string;
    order: number;
    group: string;
    sensitive: boolean;
    defaultValue?: unknown;
    options: Array<{ value: string; label: string }>;
    visibleWhen?: { field: string; equals: unknown };
    schema: JsonSchemaProperty;
}

function asObject(v: unknown): JsonObject {
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as JsonObject) : {};
}

function humanizeKey(key: string): string {
    return key.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function normalizeOptions(
    rawOptions: UiFieldSchema["options"] | undefined,
    schemaEnum: unknown[] | undefined,
): Array<{ value: string; label: string }> {
    if (Array.isArray(rawOptions) && rawOptions.length > 0) {
        return rawOptions.map((opt) =>
            typeof opt === "string"
                ? { value: opt, label: opt }
                : { value: String(opt.value), label: String(opt.label ?? opt.value) },
        );
    }
    if (Array.isArray(schemaEnum) && schemaEnum.length > 0) {
        return schemaEnum.map((opt) => ({ value: String(opt), label: String(opt) }));
    }
    return [];
}

function resolveWidget(ui: UiFieldSchema | undefined, prop: JsonSchemaProperty | undefined): string {
    const rawWidget = ui?.widget ?? ui?.type;
    if (rawWidget) {
        if (rawWidget === "boolean") return "toggle";
        if (rawWidget === "string_list" || rawWidget === "json_array") return "array";
        return rawWidget;
    }
    if (Array.isArray(prop?.enum) && prop.enum.length > 0) return "select";
    if (prop?.format === "password") return "password";
    const propType = Array.isArray(prop?.type) ? prop?.type[0] : prop?.type;
    if (propType === "boolean") return "toggle";
    if (propType === "number" || propType === "integer") return "number";
    if (propType === "array") return "array";
    if (propType === "object") return "object";
    return "text";
}

function normalizeFields(
    configSchemaRaw: unknown,
    uiSchemaRaw: unknown,
): {
    fields: NormalizedField[];
    submitLabel?: string;
    supportsTestConnection: boolean;
} {
    const schemaObj = asObject(configSchemaRaw);
    const props = asObject(schemaObj.properties) as Record<string, JsonSchemaProperty>;
    const requiredSet = new Set(
        Array.isArray(schemaObj.required)
            ? schemaObj.required.filter((x): x is string => typeof x === "string")
            : [],
    );

    const uiObj = asObject(uiSchemaRaw) as IntegrationUiSchema;
    const rawFields = uiObj.fields;
    const uiMap = new Map<string, UiFieldSchema & { uiOrderIndex: number }>();
    const orderedKeys: string[] = [];

    if (Array.isArray(rawFields)) {
        rawFields.forEach((f, idx) => {
            if (f && typeof f === "object" && typeof f.key === "string" && f.key.trim()) {
                const k = f.key.trim();
                uiMap.set(k, { ...f, uiOrderIndex: idx });
                orderedKeys.push(k);
            }
        });
    } else if (rawFields && typeof rawFields === "object") {
        Object.entries(rawFields).forEach(([k, f], idx) => {
            if (f && typeof f === "object") {
                uiMap.set(k, { ...f, key: k, uiOrderIndex: idx });
                orderedKeys.push(k);
            }
        });
    }

    // If ui_schema.fields was omitted or empty, fall back to config_schema.properties;
    // otherwise include any required schema fields missing from ui_schema.fields.
    for (const k of Object.keys(props)) {
        if (!uiMap.has(k) && (orderedKeys.length === 0 || requiredSet.has(k))) {
            orderedKeys.push(k);
        }
    }

    const normalized: NormalizedField[] = orderedKeys.map((key, idx) => {
        const ui = uiMap.get(key);
        const prop = props[key] ?? {};
        const widget = resolveWidget(ui, prop);
        const sensitive = ui?.sensitive === true || widget === "password" || prop.format === "password";
        const defaultValue = ui?.default !== undefined ? ui.default : prop.default;
        const options = normalizeOptions(ui?.options, prop.enum);

        return {
            key,
            label: ui?.label ?? prop.title ?? humanizeKey(key),
            widget,
            required: ui?.required === true || requiredSet.has(key),
            placeholder: ui?.placeholder,
            help: ui?.help ?? ui?.description ?? prop.description,
            order: typeof ui?.order === "number" ? ui.order : (ui?.uiOrderIndex ?? idx) + 100,
            group: ui?.group ?? "",
            sensitive,
            defaultValue,
            options,
            visibleWhen: ui?.visible_when,
            schema: prop,
        };
    });

    normalized.sort((a, b) => a.order - b.order);

    return {
        fields: normalized,
        submitLabel: typeof uiObj.submit_label === "string" ? uiObj.submit_label : undefined,
        supportsTestConnection: uiObj.supports_test_connection === true,
    };
}

function buildDefaultValues(
    fields: NormalizedField[],
    initialValues?: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
        if (initialValues && initialValues[f.key] !== undefined) {
            out[f.key] = initialValues[f.key];
        } else if (f.defaultValue !== undefined) {
            out[f.key] = f.defaultValue;
        } else if (f.widget === "toggle") {
            out[f.key] = false;
        } else if (f.widget === "array") {
            out[f.key] = [];
        } else if (f.widget === "object") {
            out[f.key] = {};
        } else if (f.widget === "select" && f.options.length > 0) {
            out[f.key] = f.options[0]?.value ?? "";
        } else {
            out[f.key] = "";
        }
    }
    return out;
}

function validateField(field: NormalizedField, value: unknown): string | null {
    const isEmpty =
        value === undefined ||
        value === null ||
        (typeof value === "string" && value.trim().length === 0) ||
        (Array.isArray(value) && value.length === 0);

    if (field.required && isEmpty) {
        return `${field.label} is required.`;
    }
    if (isEmpty) return null;

    if (field.widget === "number" || field.schema.type === "number" || field.schema.type === "integer") {
        const num = typeof value === "number" ? value : Number(value);
        if (!Number.isFinite(num)) {
            return `${field.label} must be a valid number.`;
        }
        if (typeof field.schema.minimum === "number" && num < field.schema.minimum) {
            return `${field.label} must be at least ${field.schema.minimum}.`;
        }
        if (typeof field.schema.maximum === "number" && num > field.schema.maximum) {
            return `${field.label} must be at most ${field.schema.maximum}.`;
        }
    }

    if (typeof value === "string") {
        if (typeof field.schema.minLength === "number" && value.trim().length < field.schema.minLength) {
            return `${field.label} must be at least ${field.schema.minLength} characters.`;
        }
        if (typeof field.schema.maxLength === "number" && value.trim().length > field.schema.maxLength) {
            return `${field.label} must be at most ${field.schema.maxLength} characters.`;
        }
    }

    return null;
}

function sanitizeConfigPayload(
    fields: NormalizedField[],
    values: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
        if (f.visibleWhen) {
            if (values[f.visibleWhen.field] !== f.visibleWhen.equals) {
                continue;
            }
        }
        const raw = values[f.key];
        if (f.widget === "toggle") {
            out[f.key] = Boolean(raw);
            continue;
        }
        if (f.widget === "number") {
            if (raw === "" || raw === undefined || raw === null) continue;
            const num = typeof raw === "number" ? raw : Number(raw);
            if (Number.isFinite(num)) {
                out[f.key] = num;
            }
            continue;
        }
        if (f.widget === "array") {
            if (!Array.isArray(raw) || raw.length === 0) continue;
            const isObjectArray =
                f.schema.items?.type === "object" || f.schema.items?.properties !== undefined;
            if (isObjectArray) {
                const cleaned = raw
                    .filter(
                        (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
                    )
                    .map((item) => {
                        const row: Record<string, unknown> = {};
                        const itemProps = f.schema.items?.properties ?? {};
                        for (const [pk, pv] of Object.entries(item)) {
                            const pSchema = itemProps[pk];
                            if (pSchema?.type === "integer" || pSchema?.type === "number") {
                                if (pv !== "" && pv !== undefined && pv !== null) {
                                    const num = Number(pv);
                                    if (Number.isFinite(num)) row[pk] = num;
                                }
                            } else if (pSchema?.type === "boolean") {
                                row[pk] = Boolean(pv);
                            } else if (typeof pv === "string") {
                                if (pv.trim()) row[pk] = pv.trim();
                            } else if (pv !== undefined && pv !== null) {
                                row[pk] = pv;
                            }
                        }
                        return row;
                    })
                    .filter((row) => Object.keys(row).length > 0);
                if (cleaned.length > 0) out[f.key] = cleaned;
            } else {
                const cleaned = raw.map((v) => String(v).trim()).filter((v) => v.length > 0);
                if (cleaned.length > 0) out[f.key] = cleaned;
            }
            continue;
        }
        if (f.widget === "object") {
            if (typeof raw === "object" && raw !== null && Object.keys(raw).length > 0) {
                out[f.key] = raw;
            }
            continue;
        }
        if (typeof raw === "string") {
            const trimmed = raw.trim();
            if (trimmed.length > 0) {
                out[f.key] = trimmed;
            }
        } else if (raw !== undefined && raw !== null) {
            out[f.key] = raw;
        }
    }
    return out;
}

function flowIcon(flowType: string) {
    switch (flowType) {
        case "qr_code":
            return QrCode;
        case "lan_discover":
            return Radar;
        case "hap_pin":
            return KeyRound;
        case "pair_button":
            return Radio;
        case "wifi_migrate":
            return Wifi;
        default:
            return CheckCircle2;
    }
}

interface ArrayEditorProps {
    field: NormalizedField;
    value: unknown[];
    onChange: (next: unknown[]) => void;
}

function ArrayFieldEditor({ field, value, onChange }: ArrayEditorProps) {
    const itemSchema = field.schema.items;
    const itemProps = itemSchema?.properties;
    const isObjectItems = itemSchema?.type === "object" || Boolean(itemProps);

    if (!isObjectItems) {
        const items = value.map((v) => String(v ?? ""));
        return (
            <div className="space-y-2">
                {items.map((item, idx) => (
                    <div key={`${field.key}-${idx}`} className="flex items-center gap-2">
                        <Input
                            value={item}
                            onChange={(e) => {
                                const next = [...items];
                                next[idx] = e.target.value;
                                onChange(next);
                            }}
                            placeholder={field.placeholder ?? "Enter value"}
                            className="h-9 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                        />
                        <button
                            type="button"
                            aria-label={`Remove ${field.label} item ${idx + 1}`}
                            onClick={() => onChange(items.filter((_, i) => i !== idx))}
                            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--status-err)]"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    </div>
                ))}
                <button
                    type="button"
                    onClick={() => onChange([...items, ""])}
                    className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-3 text-[11.5px] font-semibold text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                >
                    <Plus className="h-3.5 w-3.5" /> Add Item
                </button>
            </div>
        );
    }

    const propEntries = Object.entries(itemProps ?? {});
    const rows = value.filter(
        (row): row is Record<string, unknown> => typeof row === "object" && row !== null,
    );

    const createBlankRow = (): Record<string, unknown> => {
        if (propEntries.length === 0) {
            return { name: "", value: "" };
        }
        const blank: Record<string, unknown> = {};
        for (const [pk, ps] of propEntries) {
            if (ps.default !== undefined) {
                blank[pk] = ps.default;
            } else if (ps.type === "boolean") {
                blank[pk] = false;
            } else if (Array.isArray(ps.enum) && ps.enum.length > 0) {
                blank[pk] = ps.enum[0];
            } else {
                blank[pk] = "";
            }
        }
        return blank;
    };

    return (
        <div className="space-y-2.5">
            {rows.map((row, rowIdx) => (
                <div
                    key={`${field.key}-row-${rowIdx}`}
                    className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5"
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                            {field.label} #{rowIdx + 1}
                        </span>
                        <button
                            type="button"
                            aria-label={`Remove ${field.label} row ${rowIdx + 1}`}
                            onClick={() => onChange(rows.filter((_, i) => i !== rowIdx))}
                            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--status-err)] hover:underline"
                        >
                            <Trash2 className="h-3 w-3" /> Remove
                        </button>
                    </div>

                    {propEntries.length === 0 ? (
                        <textarea
                            rows={3}
                            value={JSON.stringify(row, null, 2)}
                            onChange={(e) => {
                                try {
                                    const parsed = JSON.parse(e.target.value) as Record<string, unknown>;
                                    const next = [...rows];
                                    next[rowIdx] = parsed;
                                    onChange(next);
                                } catch {
                                    // Wait until JSON is valid
                                }
                            }}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[11px] text-[var(--text-primary)]"
                        />
                    ) : (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {propEntries.map(([pk, ps]) => {
                                const val = row[pk];
                                const label = ps.title ?? humanizeKey(pk);
                                const isBool = ps.type === "boolean";
                                const isEnum = Array.isArray(ps.enum) && ps.enum.length > 0;
                                const isPassword = ps.format === "password";
                                const isNum = ps.type === "integer" || ps.type === "number";

                                if (isBool) {
                                    return (
                                        <label
                                            key={pk}
                                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)]"
                                        >
                                            <span>{label}</span>
                                            <Switch.Root
                                                checked={Boolean(val)}
                                                onCheckedChange={(checked) => {
                                                    const next = [...rows];
                                                    next[rowIdx] = { ...row, [pk]: checked };
                                                    onChange(next);
                                                }}
                                                className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] transition data-[checked]:bg-[var(--accent)]"
                                            >
                                                <Switch.Thumb className="block h-3.5 w-3.5 translate-x-0.5 rounded-full bg-[var(--bg-surface-solid)] shadow-xs transition data-[checked]:translate-x-4.5" />
                                            </Switch.Root>
                                        </label>
                                    );
                                }

                                if (isEnum) {
                                    return (
                                        <div key={pk}>
                                            <span className="mb-1 block text-[10.5px] font-medium text-[var(--text-muted)]">
                                                {label}
                                            </span>
                                            <select
                                                value={String(val ?? ps.enum?.[0] ?? "")}
                                                onChange={(e) => {
                                                    const next = [...rows];
                                                    next[rowIdx] = { ...row, [pk]: e.target.value };
                                                    onChange(next);
                                                }}
                                                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)]"
                                            >
                                                {ps.enum?.map((opt) => (
                                                    <option key={String(opt)} value={String(opt)}>
                                                        {String(opt)}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    );
                                }

                                return (
                                    <div key={pk}>
                                        <span className="mb-1 block text-[10.5px] font-medium text-[var(--text-muted)]">
                                            {label}
                                        </span>
                                        <Input
                                            type={isPassword ? "password" : isNum ? "number" : "text"}
                                            value={val === undefined || val === null ? "" : String(val)}
                                            onChange={(e) => {
                                                const next = [...rows];
                                                next[rowIdx] = { ...row, [pk]: e.target.value };
                                                onChange(next);
                                            }}
                                            placeholder={label}
                                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11.5px] text-[var(--text-primary)]"
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            ))}
            <button
                type="button"
                onClick={() => onChange([...rows, createBlankRow()])}
                className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-3 text-[11.5px] font-semibold text-[var(--accent)] hover:bg-[var(--bg-hover)]"
            >
                <Plus className="h-3.5 w-3.5" /> Add {field.label} Entry
            </button>
        </div>
    );
}

interface SchemaFieldsFormProps {
    formId: string;
    configSchema: unknown;
    uiSchema: unknown;
    initialValues?: Record<string, unknown>;
    includeInstanceName?: boolean;
    defaultInstanceName?: string;
    submitLabelFallback?: string;
    submitting?: boolean;
    externalError?: string | null;
    externalSuccess?: string | null;
    onSubmit: (payload: { name: string; values: Record<string, unknown> }) => Promise<void> | void;
}

const INSTANCE_NAME_FIELD_KEY = "sentinelInstanceName";

function SchemaFieldsForm({
    formId,
    configSchema,
    uiSchema,
    initialValues,
    includeInstanceName = false,
    defaultInstanceName = "",
    submitLabelFallback = "Connect",
    submitting = false,
    externalError,
    externalSuccess,
    onSubmit,
}: SchemaFieldsFormProps) {
    const { fields, submitLabel } = useMemo(
        () => normalizeFields(configSchema, uiSchema),
        [configSchema, uiSchema],
    );

    const defaults = useMemo<Record<string, unknown>>(
        () => ({
            ...(includeInstanceName ? { [INSTANCE_NAME_FIELD_KEY]: defaultInstanceName } : {}),
            ...buildDefaultValues(fields, initialValues),
        }),
        [defaultInstanceName, fields, includeInstanceName, initialValues],
    );

    const [revealed, setRevealed] = useState<Record<string, boolean>>({});
    const [validationError, setValidationError] = useState<string | null>(null);

    const form = useForm({
        defaultValues: defaults,
        onSubmit: async ({ value }) => {
            setValidationError(null);
            const valRecord = value as Record<string, unknown>;
            for (const f of fields) {
                if (f.visibleWhen && valRecord[f.visibleWhen.field] !== f.visibleWhen.equals) {
                    continue;
                }
                const err = validateField(f, valRecord[f.key]);
                if (err) {
                    setValidationError(err);
                    return;
                }
            }
            const cleanValues = sanitizeConfigPayload(fields, valRecord);
            const rawName =
                typeof valRecord[INSTANCE_NAME_FIELD_KEY] === "string"
                    ? valRecord[INSTANCE_NAME_FIELD_KEY].trim()
                    : "";
            await onSubmit({
                name: rawName || defaultInstanceName,
                values: cleanValues,
            });
        },
    });

    const grouped = useMemo(() => {
        const groups: Array<{ title: string; fields: NormalizedField[] }> = [];
        const byGroup = new Map<string, NormalizedField[]>();
        for (const f of fields) {
            const g = f.group || "";
            const list = byGroup.get(g) ?? [];
            list.push(f);
            byGroup.set(g, list);
        }
        for (const [title, list] of byGroup) {
            groups.push({ title, fields: list });
        }
        return groups;
    }, [fields]);

    const combinedError = validationError ?? externalError;

    return (
        <form
            id={formId}
            onSubmit={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void form.handleSubmit();
            }}
            className="space-y-3"
        >
            {includeInstanceName && (
                <form.Field name={INSTANCE_NAME_FIELD_KEY}>
                    {(f) => (
                        <Field.Root className="space-y-1">
                            <Field.Label className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                Instance Name
                            </Field.Label>
                            <Input
                                value={String(f.state.value ?? "")}
                                onBlur={f.handleBlur}
                                onChange={(e) => f.handleChange(e.target.value)}
                                placeholder={defaultInstanceName}
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                            />
                        </Field.Root>
                    )}
                </form.Field>
            )}

            <form.Subscribe selector={(s) => s.values}>
                {(allValues) => {
                    const valMap = allValues as Record<string, unknown>;
                    return grouped.map((grp) => {
                        const visibleFields = grp.fields.filter((f) => {
                            if (!f.visibleWhen) return true;
                            return valMap[f.visibleWhen.field] === f.visibleWhen.equals;
                        });
                        if (visibleFields.length === 0) return null;

                        return (
                            <div key={grp.title || "__default"} className="space-y-2.5">
                                {grp.title && (
                                    <div className="border-b border-[var(--border-subtle)]/70 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        {grp.title}
                                    </div>
                                )}
                                {visibleFields.map((fieldDef) => (
                                    <form.Field
                                        key={fieldDef.key}
                                        name={fieldDef.key}
                                        validators={{
                                            onChange: ({ value }) =>
                                                validateField(fieldDef, value) ?? undefined,
                                        }}
                                    >
                                        {(f) => {
                                            const fieldError = f.state.meta.errors?.[0];
                                            const isPass =
                                                fieldDef.widget === "password" || fieldDef.sensitive;
                                            const showPlain = Boolean(revealed[fieldDef.key]);

                                            if (fieldDef.widget === "toggle") {
                                                return (
                                                    <Field.Root className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2.5">
                                                        <div className="min-w-0">
                                                            <Field.Label className="block text-xs font-medium text-[var(--text-primary)]">
                                                                {fieldDef.label}
                                                            </Field.Label>
                                                            {fieldDef.help && (
                                                                <Field.Description className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                                                    {fieldDef.help}
                                                                </Field.Description>
                                                            )}
                                                        </div>
                                                        <Switch.Root
                                                            checked={Boolean(f.state.value)}
                                                            onCheckedChange={(checked) =>
                                                                f.handleChange(checked)
                                                            }
                                                            aria-label={fieldDef.label}
                                                            className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] transition data-[checked]:border-[var(--accent)] data-[checked]:bg-[var(--accent)]"
                                                        >
                                                            <Switch.Thumb className="block h-4.5 w-4.5 translate-x-0.5 rounded-full bg-[var(--bg-surface-solid)] shadow-sm transition data-[checked]:translate-x-5.5" />
                                                        </Switch.Root>
                                                    </Field.Root>
                                                );
                                            }

                                            if (fieldDef.widget === "select") {
                                                return (
                                                    <Field.Root className="space-y-1">
                                                        <Field.Label className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                                            {fieldDef.label}
                                                            {fieldDef.required && (
                                                                <span className="ml-1 text-[var(--accent)]">
                                                                    *
                                                                </span>
                                                            )}
                                                        </Field.Label>
                                                        <select
                                                            value={String(f.state.value ?? "")}
                                                            onBlur={f.handleBlur}
                                                            onChange={(e) => f.handleChange(e.target.value)}
                                                            className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
                                                        >
                                                            {fieldDef.options.map((opt) => (
                                                                <option key={opt.value} value={opt.value}>
                                                                    {opt.label}
                                                                </option>
                                                            ))}
                                                        </select>
                                                        {fieldDef.help && (
                                                            <Field.Description className="text-[11px] text-[var(--text-muted)]">
                                                                {fieldDef.help}
                                                            </Field.Description>
                                                        )}
                                                        {fieldError && (
                                                            <Field.Error className="text-[11px] text-[var(--status-err)]">
                                                                {String(fieldError)}
                                                            </Field.Error>
                                                        )}
                                                    </Field.Root>
                                                );
                                            }

                                            if (fieldDef.widget === "array") {
                                                const arrVal = Array.isArray(f.state.value)
                                                    ? f.state.value
                                                    : [];
                                                return (
                                                    <Field.Root className="space-y-1.5">
                                                        <Field.Label className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                                            {fieldDef.label}
                                                            {fieldDef.required && (
                                                                <span className="ml-1 text-[var(--accent)]">
                                                                    *
                                                                </span>
                                                            )}
                                                        </Field.Label>
                                                        <ArrayFieldEditor
                                                            field={fieldDef}
                                                            value={arrVal}
                                                            onChange={(next) => f.handleChange(next)}
                                                        />
                                                        {fieldDef.help && (
                                                            <Field.Description className="text-[11px] text-[var(--text-muted)]">
                                                                {fieldDef.help}
                                                            </Field.Description>
                                                        )}
                                                    </Field.Root>
                                                );
                                            }

                                            if (fieldDef.widget === "textarea") {
                                                return (
                                                    <Field.Root className="space-y-1">
                                                        <Field.Label className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                                            {fieldDef.label}
                                                            {fieldDef.required && (
                                                                <span className="ml-1 text-[var(--accent)]">
                                                                    *
                                                                </span>
                                                            )}
                                                        </Field.Label>
                                                        <textarea
                                                            rows={3}
                                                            value={String(f.state.value ?? "")}
                                                            onBlur={f.handleBlur}
                                                            onChange={(e) => f.handleChange(e.target.value)}
                                                            placeholder={fieldDef.placeholder}
                                                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                                                        />
                                                        {fieldDef.help && (
                                                            <Field.Description className="text-[11px] text-[var(--text-muted)]">
                                                                {fieldDef.help}
                                                            </Field.Description>
                                                        )}
                                                    </Field.Root>
                                                );
                                            }

                                            const inputType = isPass
                                                ? showPlain
                                                    ? "text"
                                                    : "password"
                                                : fieldDef.widget === "number"
                                                  ? "number"
                                                  : fieldDef.widget === "email"
                                                    ? "email"
                                                    : fieldDef.widget === "url"
                                                      ? "url"
                                                      : "text";
                                            const mono =
                                                fieldDef.widget === "host" ||
                                                fieldDef.widget === "url" ||
                                                fieldDef.widget === "number" ||
                                                isPass;

                                            return (
                                                <Field.Root className="space-y-1">
                                                    <Field.Label className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                                        {fieldDef.label}
                                                        {fieldDef.required && (
                                                            <span className="ml-1 text-[var(--accent)]">
                                                                *
                                                            </span>
                                                        )}
                                                    </Field.Label>
                                                    <div className="relative">
                                                        <Input
                                                            type={inputType}
                                                            value={
                                                                f.state.value === undefined ||
                                                                f.state.value === null
                                                                    ? ""
                                                                    : String(f.state.value)
                                                            }
                                                            onBlur={f.handleBlur}
                                                            onChange={(e) => f.handleChange(e.target.value)}
                                                            placeholder={fieldDef.placeholder}
                                                            min={fieldDef.schema.minimum}
                                                            max={fieldDef.schema.maximum}
                                                            autoComplete={isPass ? "off" : undefined}
                                                            className={`h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] ${
                                                                mono ? "font-mono" : ""
                                                            } ${isPass ? "pr-10" : ""}`}
                                                        />
                                                        {isPass && (
                                                            <button
                                                                type="button"
                                                                aria-label={
                                                                    showPlain
                                                                        ? `Hide ${fieldDef.label}`
                                                                        : `Show ${fieldDef.label}`
                                                                }
                                                                onClick={() =>
                                                                    setRevealed((prev) => ({
                                                                        ...prev,
                                                                        [fieldDef.key]: !prev[fieldDef.key],
                                                                    }))
                                                                }
                                                                className="absolute inset-y-0 right-1 flex w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                            >
                                                                {showPlain ? (
                                                                    <EyeOff className="h-3.5 w-3.5" />
                                                                ) : (
                                                                    <Eye className="h-3.5 w-3.5" />
                                                                )}
                                                            </button>
                                                        )}
                                                    </div>
                                                    {fieldDef.help && (
                                                        <Field.Description className="text-[11px] text-[var(--text-muted)]">
                                                            {fieldDef.help}
                                                        </Field.Description>
                                                    )}
                                                    {fieldError && (
                                                        <Field.Error className="text-[11px] text-[var(--status-err)]">
                                                            {String(fieldError)}
                                                        </Field.Error>
                                                    )}
                                                </Field.Root>
                                            );
                                        }}
                                    </form.Field>
                                ))}
                            </div>
                        );
                    });
                }}
            </form.Subscribe>

            {combinedError && (
                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                    {combinedError}
                </div>
            )}
            {externalSuccess && (
                <div className="rounded-xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] px-3 py-2 text-xs text-[var(--status-ok)]">
                    {externalSuccess}
                </div>
            )}

            <Button type="submit" variant="primary" size="sm" disabled={submitting} className="w-full">
                {submitting ? "Connecting…" : (submitLabel ?? submitLabelFallback)}
            </Button>
        </form>
    );
}

function buildFlowRequestBody(
    flow: SetupFlowDescriptor,
    descriptor: IntegrationDescriptor,
    name: string,
    values: Record<string, unknown>,
): Record<string, unknown> {
    const endpoint = flow.endpoint ?? "/api/v1/integrations";
    if (endpoint === "/api/v1/integrations") {
        return {
            provider_key: descriptor.provider_key,
            name: name || descriptor.display_name,
            enabled: true,
            config: values,
        };
    }
    if (flow.flow_type === "hap_pin" || endpoint.endsWith("/hap/pair")) {
        const setupCode =
            typeof values.setup_code === "string"
                ? values.setup_code
                : typeof values.pin === "string"
                  ? values.pin
                  : "";
        return {
            host: values.host,
            port: typeof values.port === "number" ? values.port : Number(values.port) || 3689,
            setup_code: setupCode,
            name: name || descriptor.display_name,
            provider_key: descriptor.provider_key,
        };
    }
    if (flow.flow_type === "pair_button" || endpoint.endsWith("/hue/pair")) {
        return {
            host: values.host,
            name: name || descriptor.display_name,
        };
    }
    if (flow.flow_type === "qr_code" || endpoint.endsWith("/parse-qr")) {
        const raw =
            typeof values.raw === "string"
                ? values.raw
                : typeof values.payload === "string"
                  ? values.payload
                  : "";
        return { raw };
    }
    return values;
}

export interface SchemaConfigFormProps {
    descriptor: IntegrationDescriptor;
    initialValues?: Record<string, unknown>;
    initialInstanceName?: string;
    includeInstanceName?: boolean;
    onConnected?: (instance?: IntegrationInstance) => void;
}

export function SchemaConfigForm({
    descriptor,
    initialValues,
    initialInstanceName,
    includeInstanceName = false,
    onConnected,
}: SchemaConfigFormProps) {
    const flows = descriptor.setup_flows ?? [];
    const guidedFlows = flows.filter((fl) => fl.flow_type !== "form");
    const hasGuided = guidedFlows.length > 0;
    const defaultTab = hasGuided ? guidedFlows[0]!.id : "config";

    const [activeTab, setActiveTab] = useState<string>(defaultTab);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);
    const [flowOutput, setFlowOutput] = useState<unknown>(null);

    const handleConfigSubmit = async ({
        name,
        values,
    }: {
        name: string;
        values: Record<string, unknown>;
    }) => {
        setSubmitting(true);
        setError(null);
        setSuccess(null);
        try {
            const inst = await api.createIntegration({
                provider_key: descriptor.provider_key,
                name: name || descriptor.display_name,
                enabled: true,
                config: values,
            });
            setSuccess(`Connected ${inst.name}.`);
            onConnected?.(inst);
        } catch (err) {
            setError(err instanceof Error ? err.message : `Failed to connect ${descriptor.display_name}`);
        } finally {
            setSubmitting(false);
        }
    };

    const handleFlowSubmit = async (
        flow: SetupFlowDescriptor,
        { name, values }: { name: string; values: Record<string, unknown> },
    ) => {
        const endpoint = flow.endpoint ?? "/api/v1/integrations";
        const method = (flow.method ?? "POST").toUpperCase();
        const body = buildFlowRequestBody(flow, descriptor, name, values);

        setSubmitting(true);
        setError(null);
        setSuccess(null);
        setFlowOutput(null);
        try {
            const result = await api.invokeSetupFlow<unknown>(endpoint, method, body);
            setFlowOutput(result);
            setSuccess(`${flow.title} completed.`);
            if (
                endpoint === "/api/v1/integrations" ||
                flow.flow_type === "hap_pin" ||
                flow.flow_type === "pair_button"
            ) {
                onConnected?.(result as IntegrationInstance);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : `${flow.title} failed`);
        } finally {
            setSubmitting(false);
        }
    };

    if (!hasGuided) {
        return (
            <SchemaFieldsForm
                key={`${descriptor.provider_key}-config`}
                formId={`schema-config-${descriptor.provider_key}`}
                configSchema={descriptor.config_schema}
                uiSchema={descriptor.ui_schema}
                initialValues={initialValues}
                includeInstanceName={includeInstanceName}
                defaultInstanceName={initialInstanceName ?? descriptor.display_name}
                submitting={submitting}
                externalError={error}
                externalSuccess={success}
                onSubmit={handleConfigSubmit}
            />
        );
    }

    return (
        <Tabs.Root
            value={activeTab}
            onValueChange={(next) => {
                setActiveTab(String(next));
                setError(null);
                setSuccess(null);
                setFlowOutput(null);
            }}
            className="space-y-3"
        >
            <Tabs.List className="flex flex-wrap gap-1.5 rounded-xl bg-[var(--bg-subtle)] p-1">
                {guidedFlows.map((fl) => {
                    const Icon = flowIcon(fl.flow_type);
                    return (
                        <Tabs.Tab
                            key={fl.id}
                            value={fl.id}
                            className="inline-flex min-h-[34px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition data-[active]:bg-[var(--bg-surface)] data-[active]:text-[var(--text-primary)] data-[active]:shadow-xs"
                        >
                            <Icon className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>{fl.title}</span>
                        </Tabs.Tab>
                    );
                })}
                <Tabs.Tab
                    value="config"
                    className="inline-flex min-h-[34px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition data-[active]:bg-[var(--bg-surface)] data-[active]:text-[var(--text-primary)] data-[active]:shadow-xs"
                >
                    <span>Manual Config</span>
                </Tabs.Tab>
            </Tabs.List>

            {guidedFlows.map((fl) => (
                <Tabs.Panel key={fl.id} value={fl.id} className="space-y-2.5">
                    <div className="rounded-xl border border-[var(--accent)]/25 bg-[var(--accent-soft)]/20 p-3 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                        {fl.description}
                    </div>
                    <SchemaFieldsForm
                        key={`${descriptor.provider_key}-flow-${fl.id}`}
                        formId={`schema-flow-${descriptor.provider_key}-${fl.id}`}
                        configSchema={fl.input_schema}
                        uiSchema={fl.ui_schema}
                        initialValues={initialValues}
                        includeInstanceName={
                            includeInstanceName &&
                            (fl.flow_type === "hap_pin" || fl.flow_type === "pair_button")
                        }
                        defaultInstanceName={initialInstanceName ?? descriptor.display_name}
                        submitLabelFallback={fl.title}
                        submitting={submitting}
                        externalError={error}
                        externalSuccess={success}
                        onSubmit={(payload) => handleFlowSubmit(fl, payload)}
                    />
                    {flowOutput !== null && (
                        <div className="max-h-48 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                            {Array.isArray(flowOutput) ? (
                                <div className="space-y-1.5">
                                    <div className="font-sans text-[11px] font-semibold text-[var(--text-primary)]">
                                        Discovered {flowOutput.length}{" "}
                                        {flowOutput.length === 1 ? "item" : "items"}
                                    </div>
                                    <pre className="whitespace-pre-wrap break-words">
                                        {JSON.stringify(flowOutput, null, 2)}
                                    </pre>
                                </div>
                            ) : (
                                <pre className="whitespace-pre-wrap break-words">
                                    {JSON.stringify(flowOutput, null, 2)}
                                </pre>
                            )}
                        </div>
                    )}
                </Tabs.Panel>
            ))}

            <Tabs.Panel value="config">
                <SchemaFieldsForm
                    key={`${descriptor.provider_key}-manual`}
                    formId={`schema-manual-${descriptor.provider_key}`}
                    configSchema={descriptor.config_schema}
                    uiSchema={descriptor.ui_schema}
                    initialValues={initialValues}
                    includeInstanceName={includeInstanceName}
                    defaultInstanceName={initialInstanceName ?? descriptor.display_name}
                    submitting={submitting}
                    externalError={error}
                    externalSuccess={success}
                    onSubmit={handleConfigSubmit}
                />
            </Tabs.Panel>
        </Tabs.Root>
    );
}
