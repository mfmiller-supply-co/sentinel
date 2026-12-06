import NumberFlow, { type Format } from "@number-flow/react";

/**
 * Apple-style smooth rolling digit readout backed by `@number-flow/react`.
 * Keeps strict `tabular-nums` alignment so layouts never jitter as telemetry ticks.
 */
export function RollingNumber({
    value,
    prefix,
    suffix,
    decimals,
    className,
}: {
    value: number;
    prefix?: string;
    suffix?: string;
    decimals?: number;
    className?: string;
}) {
    const format: Format | undefined =
        decimals !== undefined
            ? {
                  minimumFractionDigits: decimals,
                  maximumFractionDigits: decimals,
              }
            : undefined;

    return (
        <NumberFlow
            value={value}
            prefix={prefix}
            suffix={suffix}
            format={format}
            className={className ? `tabular-nums ${className}` : "tabular-nums"}
            willChange
        />
    );
}
