import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    Cable,
    CheckCircle2,
    Grid3X3,
    Plug,
    Trash2,
    X,
    Zap,
} from "lucide-react";
import type { HouseCircuit } from "../../api/client";
import { Badge, Button } from "../ui";
import {
    FINE_GRID_M,
    INCH_TO_M,
    NEC_HEIGHT_PRESETS,
    WALL_FIXTURE_META,
    formatMetersAsInches,
    necRomexColorForAmps,
    type TwinCustomWireRun,
    type TwinWallFixture,
    type WallChaseLevel,
    type WallFixtureKind,
    type WallGridMode,
    type WallPlaneSpec,
} from "./twinWallWiring";

const FIXTURE_PALETTE: ReadonlyArray<WallFixtureKind> = [
    "outlet_15a",
    "outlet_20a",
    "gfci",
    "usb_outlet",
    "switch_1g",
    "switch_2g",
    "switch_3g",
    "dimmer",
    "cat6a_jack",
    "outlet_240v",
];

export function TwinWallWiringPanel({
    walls,
    selectedWall,
    activeKind,
    gridMode,
    chaseLevel,
    fixtures,
    wireRuns,
    selectedFixtureId,
    circuits,
    fullscreen = false,
    onSelectWall,
    onSetActiveKind,
    onSetGridMode,
    onSetChaseLevel,
    onSelectFixture,
    onUpdateFixture,
    onDeleteFixture,
    onAutoRouteWall,
    onToggleWireVerified,
    onDeleteWireRun,
    onExit,
}: {
    walls: ReadonlyArray<WallPlaneSpec>;
    selectedWall: WallPlaneSpec | null;
    activeKind: WallFixtureKind;
    gridMode: WallGridMode;
    chaseLevel: WallChaseLevel;
    fixtures: ReadonlyArray<TwinWallFixture>;
    wireRuns: ReadonlyArray<TwinCustomWireRun>;
    selectedFixtureId: string | null;
    circuits: ReadonlyArray<HouseCircuit>;
    fullscreen?: boolean;
    onSelectWall: (wall: WallPlaneSpec) => void;
    onSetActiveKind: (kind: WallFixtureKind) => void;
    onSetGridMode: (mode: WallGridMode) => void;
    onSetChaseLevel: (level: WallChaseLevel) => void;
    onSelectFixture: (id: string | null) => void;
    onUpdateFixture: (id: string, patch: Partial<TwinWallFixture>) => void;
    onDeleteFixture: (id: string) => void;
    onAutoRouteWall: (chase: WallChaseLevel) => void;
    onToggleWireVerified: (wireRunId: string) => void;
    onDeleteWireRun: (wireRunId: string) => void;
    onExit: () => void;
}) {
    // Unique rooms with walls for easy dropdown picking on desktop & mobile
    const roomsList: Array<{ roomId: string; roomName: string }> = [];
    const seenRooms = new Set<string>();
    for (const w of walls) {
        if (!seenRooms.has(w.roomId)) {
            seenRooms.add(w.roomId);
            roomsList.push({ roomId: w.roomId, roomName: w.roomName });
        }
    }

    const activeRoomId = selectedWall?.roomId ?? roomsList[0]?.roomId ?? "";
    const wallsInRoom = walls.filter(
        (w) => w.roomId === activeRoomId || Boolean(w.roomIds?.includes(activeRoomId)),
    );
    const fixturesOnWall = selectedWall
        ? fixtures.filter(
              (f) =>
                  (f.wallId === selectedWall.wallId || f.wallId === selectedWall.id) &&
                  (f.wallSide ?? "front") === selectedWall.wallSide,
          )
        : [];
    const wireRunsOnWall = selectedWall
        ? wireRuns.filter(
              (r) =>
                  (r.wallId === selectedWall.wallId || r.wallId === selectedWall.id) &&
                  (r.wallSide ?? "front") === selectedWall.wallSide,
          )
        : [];
    const selectedFixture = selectedFixtureId
        ? (fixtures.find((f) => f.id === selectedFixtureId) ?? null)
        : null;

    const nudge = (du: number, dv: number) => {
        if (!selectedFixture || !selectedWall) return;
        const nextU = Math.max(0.15, Math.min(selectedWall.widthM - 0.15, selectedFixture.uM + du));
        const nextV = Math.max(0.18, Math.min(selectedWall.heightM - 0.15, selectedFixture.vM + dv));
        onUpdateFixture(selectedFixture.id, {
            uM: Math.round(nextU * 1000) / 1000,
            vM: Math.round(nextV * 1000) / 1000,
        });
    };

    return (
        <aside
            aria-label="Wall Wiring Studio"
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[64dvh] flex-col overflow-hidden rounded-2xl border border-[var(--status-info)]/50 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:max-h-none md:w-[356px] ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
            }`}
        >
            <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
                <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
            </div>

            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-4 py-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                        <Plug className="h-4 w-4 shrink-0 text-[var(--status-info)]" />
                        <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                            Wall Wiring Studio
                        </span>
                        <Badge tone="accent">{fixtures.length} placed</Badge>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {selectedWall
                            ? "Tap grid to drop · Drag any outlet or wire dot"
                            : "Click any interior wall or pick a room below"}
                    </p>
                </div>
                <button
                    type="button"
                    onClick={onExit}
                    aria-label="Exit Wall Wiring Studio"
                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-2 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                >
                    <X className="h-3.5 w-3.5" />
                    Done
                </button>
            </div>

            {/* Body */}
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain p-3.5 text-xs">
                {/* 1. Room + N/S/E/W Wall Picker */}
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/40 p-2.5">
                    <div className="flex items-center justify-between">
                        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Target Wall
                        </span>
                        {selectedWall && (
                            <span className="font-mono text-[10.5px] text-[var(--status-info)]">
                                {formatMetersAsInches(selectedWall.widthM)} W ×{" "}
                                {formatMetersAsInches(selectedWall.heightM)} H
                            </span>
                        )}
                    </div>
                    <select
                        aria-label="Select room for wall wiring"
                        value={activeRoomId}
                        onChange={(e) => {
                            const nextRoomWalls = walls.filter((w) => w.roomId === e.target.value);
                            if (nextRoomWalls[0]) onSelectWall(nextRoomWalls[0]);
                        }}
                        className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    >
                        {roomsList.map((rm) => (
                            <option key={rm.roomId} value={rm.roomId}>
                                {rm.roomName}
                            </option>
                        ))}
                    </select>
                    <div role="group" aria-label="Wall direction" className="grid grid-cols-4 gap-1">
                        {(["north", "south", "east", "west"] as const).map((side) => {
                            const match = wallsInRoom.find((w) => w.side === side);
                            const active = selectedWall?.id === match?.id;
                            const count = match ? fixtures.filter((f) => f.wallId === match.id).length : 0;
                            return (
                                <button
                                    key={side}
                                    type="button"
                                    disabled={!match}
                                    aria-pressed={active}
                                    onClick={() => match && onSelectWall(match)}
                                    className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold capitalize transition disabled:opacity-35 ${
                                        active
                                            ? "bg-[var(--status-info)] text-[var(--accent-fg)] shadow-xs"
                                            : "bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {side}
                                    {count > 0 ? ` (${count})` : ""}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* 2. Uniform Grid Lock Mode */}
                <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/40 p-2.5">
                    <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Grid3X3 className="h-3 w-3 text-[var(--status-warn)]" />
                            Grid Snap Lock
                        </span>
                        <span className="text-[10px] text-[var(--text-muted)]">
                            15&quot; · 44&quot; · 48&quot; magnetic
                        </span>
                    </div>
                    <div role="group" aria-label="Wall grid spacing" className="grid grid-cols-2 gap-1">
                        <button
                            type="button"
                            aria-pressed={gridMode === "stud_16in"}
                            onClick={() => onSetGridMode("stud_16in")}
                            className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold transition ${
                                gridMode === "stud_16in"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            16&quot; Stud Grid
                        </button>
                        <button
                            type="button"
                            aria-pressed={gridMode === "fine_4in"}
                            onClick={() => onSetGridMode("fine_4in")}
                            className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold transition ${
                                gridMode === "fine_4in"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            4&quot; Uniform Grid
                        </button>
                    </div>
                </div>

                {/* 3. Outlet & Switch Palette (Click on wall grid to drop) */}
                <div className="space-y-1.5">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Tap Wall Grid to Drop
                    </span>
                    <div role="group" aria-label="Wall fixture palette" className="grid grid-cols-2 gap-1.5">
                        {FIXTURE_PALETTE.map((kind) => {
                            const meta = WALL_FIXTURE_META[kind];
                            const active = activeKind === kind;
                            return (
                                <button
                                    key={kind}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => onSetActiveKind(kind)}
                                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                                    }`}
                                >
                                    <span
                                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: meta.accentHex }}
                                    />
                                    <span className="truncate text-[11.5px] font-semibold">
                                        {meta.shortLabel}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* 4. Selected Outlet/Switch Precision Controls */}
                {selectedFixture && selectedWall && (
                    <div className="space-y-2.5 rounded-xl border border-amber-400/50 bg-amber-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <input
                                type="text"
                                aria-label="Fixture label"
                                value={selectedFixture.label}
                                onChange={(e) =>
                                    onUpdateFixture(selectedFixture.id, { label: e.target.value })
                                }
                                className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-[var(--text-primary)] focus:border-[var(--accent)] focus:bg-[var(--bg-canvas)] focus:outline-none"
                            />
                            <button
                                type="button"
                                onClick={() => onDeleteFixture(selectedFixture.id)}
                                aria-label="Remove outlet or switch"
                                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--status-err)] transition hover:bg-[var(--status-err-bg)]"
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                            </button>
                        </div>

                        <div className="flex items-center justify-between font-mono text-[11px] text-[var(--text-secondary)]">
                            <span>Left: {formatMetersAsInches(selectedFixture.uM)}</span>
                            <span>Height: {formatMetersAsInches(selectedFixture.vM)}</span>
                        </div>

                        {/* 1-Tap NEC Height Snap Presets */}
                        <div className="grid grid-cols-4 gap-1">
                            {NEC_HEIGHT_PRESETS.map((p) => (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() =>
                                        onUpdateFixture(selectedFixture.id, {
                                            vM: Math.min(selectedWall.heightM - 0.15, p.heightM),
                                        })
                                    }
                                    className="h-6 cursor-pointer rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[10px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                >
                                    {p.inches}&quot;
                                </button>
                            ))}
                        </div>

                        {/* Fine Nudge Controls */}
                        <div className="grid grid-cols-4 gap-1">
                            <Button size="sm" variant="secondary" onClick={() => nudge(-FINE_GRID_M, 0)}>
                                <ArrowLeft className="h-3 w-3" /> 4&quot;
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => nudge(FINE_GRID_M, 0)}>
                                4&quot; <ArrowRight className="h-3 w-3" />
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => nudge(0, INCH_TO_M)}>
                                <ArrowUp className="h-3 w-3" /> 1&quot;
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => nudge(0, -INCH_TO_M)}>
                                <ArrowDown className="h-3 w-3" /> 1&quot;
                            </Button>
                        </div>

                        {/* Link to House Electrical Breaker Circuit */}
                        <div className="space-y-1">
                            <label
                                htmlFor="wall-fixture-circuit"
                                className="block text-[10.5px] font-medium text-[var(--text-muted)]"
                            >
                                Breaker Circuit
                            </label>
                            <select
                                id="wall-fixture-circuit"
                                value={selectedFixture.circuitId ?? ""}
                                onChange={(e) => {
                                    const cid = e.target.value || null;
                                    const cir = circuits.find((c) => c.id === cid);
                                    onUpdateFixture(selectedFixture.id, {
                                        circuitId: cid,
                                        amperes: cir?.amperes ?? selectedFixture.amperes ?? null,
                                    });
                                }}
                                className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)]"
                            >
                                <option value="">
                                    Unassigned ({WALL_FIXTURE_META[selectedFixture.kind].defaultAmps}A
                                    default)
                                </option>
                                {circuits.map((c) => (
                                    <option key={c.id} value={c.id}>
                                        #{c.positions.join("–")} · {c.label_verbatim}
                                        {c.amperes ? ` (${c.amperes}A)` : ""}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>
                )}

                {/* 5. Wall Wire Routing & Waypoint Refinement */}
                {selectedWall && (
                    <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/40 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <Cable className="h-3 w-3 text-[var(--status-warn)]" />
                                Wire Routing ({fixturesOnWall.length} on wall)
                            </span>
                        </div>

                        <div className="grid grid-cols-3 gap-1">
                            {(
                                [
                                    { id: "ceiling", label: "Top Plate" },
                                    { id: "midwall", label: "Mid-Wall" },
                                    { id: "floor", label: "Joist Bay" },
                                ] as const
                            ).map((opt) => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    aria-pressed={chaseLevel === opt.id}
                                    onClick={() => onSetChaseLevel(opt.id)}
                                    className={`h-7 cursor-pointer rounded-lg text-[10.5px] font-semibold transition ${
                                        chaseLevel === opt.id
                                            ? "bg-[var(--status-warn)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>

                        <Button
                            size="sm"
                            variant="primary"
                            className="w-full"
                            disabled={fixturesOnWall.length === 0}
                            onClick={() => onAutoRouteWall(chaseLevel)}
                        >
                            <Zap className="h-3.5 w-3.5" />
                            Auto-Route Wall Circuit
                        </Button>

                        {wireRunsOnWall.length > 0 && (
                            <div className="space-y-1.5 pt-1">
                                {wireRunsOnWall.map((run) => (
                                    <div
                                        key={run.id}
                                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-1.5"
                                    >
                                        <div className="flex min-w-0 items-center gap-2">
                                            <span
                                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                                style={{
                                                    backgroundColor: necRomexColorForAmps(run.amperes),
                                                }}
                                            />
                                            <div className="min-w-0">
                                                <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                                                    {run.label}
                                                </div>
                                                <div className="text-[10px] text-[var(--text-muted)]">
                                                    {run.amperes}A Romex · Drag dots on wall to refine
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => onToggleWireVerified(run.id)}
                                                title="Toggle Estimated vs Verified"
                                                className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[10px] font-semibold ${
                                                    run.verificationTier === "verified"
                                                        ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                }`}
                                            >
                                                <CheckCircle2 className="h-3 w-3" />
                                                {run.verificationTier === "verified" ? "Verified" : "Est."}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => onDeleteWireRun(run.id)}
                                                aria-label="Delete wall wire run"
                                                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3 w-3" />
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {fixturesOnWall.length > 0 && (
                            <div className="space-y-1 pt-1">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Fixtures on this Wall
                                </div>
                                {fixturesOnWall.map((fx) => (
                                    <button
                                        key={fx.id}
                                        type="button"
                                        onClick={() => onSelectFixture(fx.id)}
                                        className={`flex w-full cursor-pointer items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition ${
                                            selectedFixtureId === fx.id
                                                ? "border-amber-400/70 bg-amber-500/15 text-[var(--text-primary)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <span className="truncate font-medium">{fx.label}</span>
                                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                            {formatMetersAsInches(fx.uM)} · {formatMetersAsInches(fx.vM)}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </aside>
    );
}
