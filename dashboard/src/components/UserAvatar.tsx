export function UserAvatar({
    username,
    displayName,
    avatarUrl,
    size = "md",
    className = "",
}: {
    username: string;
    displayName?: string | null;
    avatarUrl?: string | null;
    size?: "xs" | "sm" | "md" | "lg" | "xl";
    className?: string;
}) {
    const label = (displayName?.trim() || username || "?").trim();
    const parts = label.split(/\s+/).filter(Boolean);
    const initials =
        parts.length >= 2
            ? `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase()
            : label.slice(0, 2).toUpperCase();

    const sizeClass =
        size === "xs"
            ? "h-6 w-6 text-[10px]"
            : size === "sm"
              ? "h-8 w-8 text-[11.5px]"
              : size === "lg"
                ? "h-12 w-12 text-base"
                : size === "xl"
                  ? "h-20 w-20 text-2xl"
                  : "h-10 w-10 text-sm";

    if (avatarUrl) {
        return (
            <img
                src={avatarUrl}
                alt={label}
                className={`shrink-0 rounded-full object-cover ring-1 ring-[var(--border-strong)]/60 ${sizeClass} ${className}`}
            />
        );
    }

    return (
        <span
            aria-hidden="true"
            className={`inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] font-mono font-bold uppercase text-[var(--accent)] ring-1 ring-[var(--accent)]/30 ${sizeClass} ${className}`}
        >
            {initials}
        </span>
    );
}
