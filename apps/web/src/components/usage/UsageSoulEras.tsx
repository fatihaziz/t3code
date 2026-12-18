import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type SoulEraStats,
  type SoulErasInput,
  type SoulErasReport,
} from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { msg, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  CpuIcon,
  FlameIcon,
  GitCommitHorizontalIcon,
  GitCompareArrowsIcon,
  LayersIcon,
  RefreshCwIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";

const WINDOW_CHOICES = [
  { value: "7", label: msg("7 days") },
  { value: "14", label: msg("14 days") },
  { value: "30", label: msg("30 days") },
  { value: "0", label: msg("All time") },
] as const;

const EFFORT_SERIES = [
  { key: "medium", label: msg("Medium effort"), fill: "var(--chart-1, #818cf8)" },
  { key: "high", label: msg("High effort"), fill: "var(--chart-2, #34d399)" },
  { key: "max", label: msg("Max effort"), fill: "var(--chart-3, #c084fc)" },
] as const;

function formatMinutes(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0.0m";
  return `${(sec / 60).toFixed(1)}m`;
}

function formatSizeRange(minBytes: number, maxBytes: number): string {
  const minKb = (minBytes / 1024).toFixed(1);
  const maxKb = (maxBytes / 1024).toFixed(1);
  return minKb === maxKb ? `${maxKb} KB` : `${minKb}-${maxKb} KB`;
}

function verdictPillClasses(tone: string): string {
  switch (tone) {
    case "good":
      return "border-success/30 bg-success/12 text-success";
    case "bad":
      return "border-destructive/30 bg-destructive/12 text-destructive";
    case "warn":
      return "border-warning/30 bg-warning/12 text-warning";
    default:
      return "border-border bg-muted/50 text-muted-foreground";
  }
}

function VerdictIcon({ tone }: { readonly tone: string }) {
  switch (tone) {
    case "good":
      return <CheckCircle2Icon className="size-3 shrink-0" />;
    case "bad":
      return <FlameIcon className="size-3 shrink-0" />;
    case "warn":
      return <AlertTriangleIcon className="size-3 shrink-0" />;
    default:
      return <ActivityIcon className="size-3 shrink-0" />;
  }
}

function SoulEraBarChart({
  eras,
  hovered,
  onHover,
}: {
  readonly eras: readonly SoulEraStats[];
  readonly hovered: { readonly eraId: string; readonly effort: string } | null;
  readonly onHover: (next: { readonly eraId: string; readonly effort: string } | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  let maxMin = 10;
  for (const era of eras) {
    for (const s of EFFORT_SERIES) {
      const st = era.byEffort[s.key];
      if (st && st.count > 0) {
        maxMin = Math.max(maxMin, st.medianSec / 60);
      }
    }
  }
  const yMax = Math.ceil(maxMin / 5) * 5 + 5;
  const ticks = [0, Math.round(yMax / 3), Math.round((yMax * 2) / 3), yMax];

  const chartHeight = 220;
  const topPad = 24;
  const bottomPad = 56;
  const leftPad = 42;
  const rightPad = 20;
  const groupWidth = Math.max(136, Math.min(188, Math.floor(660 / Math.max(eras.length, 1))));
  const svgWidth = leftPad + rightPad + eras.length * groupWidth;
  const svgHeight = topPad + chartHeight + bottomPad;
  const barW = 28;
  const barGap = 6;

  const hoveredEra = hovered ? eras.find((e) => e.id === hovered.eraId) : null;
  const hoveredEffort =
    hoveredEra && hovered ? (hoveredEra.byEffort[hovered.effort] ?? null) : null;

  return (
    <div className="rounded-xl border border-border/70 bg-card/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {gt`Median Task Duration (minutes) by SOUL.md Era & Reasoning Effort`}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {gt`Controlled for reasoning_effort so effort=max runs do not distort SOUL.md blame.`}
          </p>
        </div>
        {hoveredEra && hoveredEffort && hovered ? (
          <div className="rounded-md border border-border bg-background/90 px-2.5 py-1 text-xs tabular-nums text-foreground shadow-xs">
            <span className="font-medium">{hoveredEra.name}</span>
            {" · "}
            <span className="capitalize">{hovered.effort}</span>
            {": "}
            <span className="font-semibold">{formatMinutes(hoveredEffort.medianSec)}</span>{" "}
            {gt`(n=${hoveredEffort.count}, ${hoveredEffort.avgTools.toFixed(1)} tools, ${hoveredEffort.stallRatePct.toFixed(0)}% >15m)`}
          </div>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        {EFFORT_SERIES.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span
              className="inline-block size-2.5 rounded-xs"
              style={{ backgroundColor: s.fill }}
            />
            {m(s.label)}
          </span>
        ))}
      </div>

      <div className="mt-3 overflow-x-auto">
        <svg
          width={svgWidth}
          height={svgHeight}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="min-w-full"
          role="img"
          aria-label={gt`Median task duration by SOUL.md era and reasoning effort`}
        >
          {ticks.map((t) => {
            const y = topPad + chartHeight - (t / yMax) * chartHeight;
            return (
              <g key={t}>
                <line
                  x1={leftPad}
                  x2={svgWidth - rightPad}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeOpacity={0.12}
                  strokeDasharray={t === 0 ? undefined : "3 3"}
                />
                <text
                  x={leftPad - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-muted-foreground text-2xs tabular-nums"
                >
                  {`${t}m`}
                </text>
              </g>
            );
          })}

          {eras.map((era, eraIdx) => {
            const groupCenter = leftPad + eraIdx * groupWidth + groupWidth / 2;
            const totalBarsWidth =
              EFFORT_SERIES.length * barW + (EFFORT_SERIES.length - 1) * barGap;
            const startX = groupCenter - totalBarsWidth / 2;
            const sizeKb = (era.maxBytes / 1024).toFixed(1);
            const eraSubtext = era.hasOverlay
              ? gt`${era.dateRange} (${sizeKb}KB +overlay)`
              : `${era.dateRange} (${sizeKb}KB)`;

            return (
              <g key={era.id}>
                {EFFORT_SERIES.map((s, sIdx) => {
                  const st = era.byEffort[s.key];
                  const valMin = st && st.count > 0 ? st.medianSec / 60 : 0;
                  const barH = valMin > 0 ? Math.max(4, (valMin / yMax) * chartHeight) : 0;
                  const x = startX + sIdx * (barW + barGap);
                  const y = topPad + chartHeight - barH;
                  const isHovered = hovered?.eraId === era.id && hovered?.effort === s.key;

                  return (
                    <g
                      key={s.key}
                      onMouseEnter={() => {
                        if (st && st.count > 0) onHover({ eraId: era.id, effort: s.key });
                      }}
                      onMouseLeave={() => onHover(null)}
                      className={st && st.count > 0 ? "cursor-pointer" : undefined}
                    >
                      {barH > 0 ? (
                        <>
                          <rect
                            x={x}
                            y={y}
                            width={barW}
                            height={barH}
                            rx={4}
                            fill={s.fill}
                            fillOpacity={isHovered ? 1 : 0.86}
                          />
                          <text
                            x={x + barW / 2}
                            y={y - 6}
                            textAnchor="middle"
                            className="fill-foreground text-2xs font-medium tabular-nums"
                          >
                            {`${valMin.toFixed(1)}m`}
                          </text>
                        </>
                      ) : (
                        <line
                          x1={x + 4}
                          x2={x + barW - 4}
                          y1={topPad + chartHeight - 1}
                          y2={topPad + chartHeight - 1}
                          stroke="currentColor"
                          strokeOpacity={0.22}
                          strokeWidth={1.5}
                        />
                      )}
                    </g>
                  );
                })}

                <text
                  x={groupCenter}
                  y={topPad + chartHeight + 18}
                  textAnchor="middle"
                  className={cn(
                    "text-2xs font-semibold",
                    era.verdictTone === "good"
                      ? "fill-success"
                      : era.verdictTone === "bad"
                        ? "fill-destructive"
                        : era.verdictTone === "warn"
                          ? "fill-warning"
                          : "fill-foreground",
                  )}
                >
                  {era.name}
                </text>
                <text
                  x={groupCenter}
                  y={topPad + chartHeight + 34}
                  textAnchor="middle"
                  className="fill-muted-foreground text-2xs tabular-nums"
                >
                  {eraSubtext}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function SoulErasSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
      <Skeleton className="h-80" />
      <Skeleton className="h-56" />
    </div>
  );
}

export function UsageSoulErasSection({
  environmentId,
  refreshNonce,
  onForceRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly refreshNonce: number;
  readonly onForceRefresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [days, setDays] = useState<number>(14);
  const [model, setModel] = useState<string>("gpt-6.3-astra");
  const [forceRefresh, setForceRefresh] = useState<boolean>(false);
  const [hovered, setHovered] = useState<{
    readonly eraId: string;
    readonly effort: string;
  } | null>(null);

  const queryInput: SoulErasInput = {
    days,
    model,
    forceRefresh: forceRefresh || refreshNonce > 0,
  };

  const result = useAtomValue(
    serverEnvironment.soulEras({
      environmentId,
      input: queryInput,
    }),
  );

  const report: SoulErasReport | null = AsyncResult.getOrElse(result, () => null);
  const errorText = result._tag === "Failure" ? Cause.pretty(result.cause) : null;

  const modelChoices = [
    "all",
    ...(report?.availableModels ?? []),
    ...(model !== "all" && !(report?.availableModels ?? []).includes(model) ? [model] : []),
  ];

  const handleReclassify = () => {
    setForceRefresh(true);
    onForceRefresh();
  };

  const selectedWindowChoice = WINDOW_CHOICES.find((w) => w.value === String(days));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/50 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
            <GitCompareArrowsIcon className="size-3.5 text-primary" />
            {gt`SOUL.md Era Blame`}
          </span>

          {report ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-2xs text-muted-foreground">
              <CpuIcon className="size-3" />
              {report.eraSource === "gemini-decision-2"
                ? gt`${report.decisionModel} (${report.decisionElapsedMs}ms)`
                : report.eraSource === "cache"
                  ? gt`${report.decisionModel} (cached)`
                  : gt`Heuristic fallback`}
            </span>
          ) : null}

          {report ? (
            <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground tabular-nums">
              <GitCommitHorizontalIcon className="size-3" />
              {`${report.totalCommits}`}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={model}
            onValueChange={(v) => {
              if (v) {
                setForceRefresh(false);
                setModel(v);
              }
            }}
          >
            <SelectTrigger
              size="compact"
              variant="ghost"
              aria-label={gt`Model filter`}
              className="w-auto min-w-0"
            >
              <SelectValue>{model === "all" ? gt`All models` : model}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {modelChoices.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {choice === "all" ? gt`All models` : choice}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>

          <Select
            value={String(days)}
            onValueChange={(v) => {
              if (v !== null) {
                setForceRefresh(false);
                setDays(Number(v));
              }
            }}
          >
            <SelectTrigger
              size="compact"
              variant="ghost"
              aria-label={gt`Era window`}
              className="w-auto min-w-0"
            >
              <SelectValue>
                {selectedWindowChoice ? m(selectedWindowChoice.label) : `${days}d`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {WINDOW_CHOICES.map((w) => (
                <SelectItem key={w.value} value={w.value}>
                  {m(w.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>

          <Button size="xs" variant="outline" onClick={handleReclassify} disabled={result.waiting}>
            <RefreshCwIcon className={cn("size-3", result.waiting && "animate-spin")} />
            {gt`Re-run Decision API`}
          </Button>
        </div>
      </div>

      {report?.decisionError ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {gt`Decision API unavailable; using commit-delta heuristic fallback.`}
            {` (${report.decisionError})`}
          </span>
        </div>
      ) : null}

      {result.waiting && !report ? (
        <SoulErasSkeleton />
      ) : errorText && !report ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-6 py-10 text-center">
          <AlertTriangleIcon className="size-6 text-destructive" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {gt`Could not analyze SOUL.md eras`}
            </p>
            <p className="max-w-lg text-xs text-muted-foreground">{errorText}</p>
          </div>
          <Button size="sm" variant="outline" onClick={handleReclassify}>
            <RefreshCwIcon className="size-3.5" />
            {gt`Retry`}
          </Button>
        </div>
      ) : !report || report.eras.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border/70 bg-card/40 px-6 py-12 text-center">
          <LayersIcon className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">
            {gt`No matching SOUL.md tasks found in this window`}
          </p>
          <p className="text-xs text-muted-foreground">
            {gt`Try switching the model filter to All models or expanding the time window.`}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border/70 bg-card/70 p-4">
              <div className="flex items-center justify-between text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                <span>{gt`Tasks Analyzed`}</span>
                <ActivityIcon className="size-3.5 text-primary" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums text-foreground">
                {report.kpis.totalTasks}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {gt`${report.kpis.dateScope} · exact SOUL match`}
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-card/70 p-4">
              <div className="flex items-center justify-between text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                <span>
                  {report.kpis.peakEra
                    ? gt`Peak Era (Era ${report.kpis.peakEra.eraIndex} · ${report.kpis.peakEra.effort.toUpperCase()})`
                    : gt`Peak Era`}
                </span>
                <TrendingDownIcon className="size-3.5 text-success" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums text-success">
                {report.kpis.peakEra ? formatMinutes(report.kpis.peakEra.medianSec) : "-"}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {report.kpis.peakEra
                  ? gt`${Math.round(report.kpis.peakEra.medianSec)}s med · ${report.kpis.peakEra.userCorrectionRatePct.toFixed(0)}% corr (n=${report.kpis.peakEra.taskCount})`
                  : gt`Need >=3 tasks in an era`}
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-card/70 p-4">
              <div className="flex items-center justify-between text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                <span>
                  {report.kpis.worstEra
                    ? gt`Worst Era (Era ${report.kpis.worstEra.eraIndex} · ${report.kpis.worstEra.effort.toUpperCase()})`
                    : gt`Worst Era`}
                </span>
                <TrendingUpIcon className="size-3.5 text-destructive" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums text-destructive">
                {report.kpis.worstEra ? formatMinutes(report.kpis.worstEra.medianSec) : "-"}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {report.kpis.worstEra
                  ? gt`${Math.round(report.kpis.worstEra.medianSec)}s med · ${report.kpis.worstEra.userCorrectionRatePct.toFixed(0)}% corr (n=${report.kpis.worstEra.taskCount})`
                  : gt`Need >=3 tasks in an era`}
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-card/70 p-4">
              <div className="flex items-center justify-between text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                <span>
                  {report.kpis.latestEraIndex
                    ? gt`Era ${report.kpis.latestEraIndex} Tail Stalls (>15m)`
                    : gt`Latest Tail Stalls (>15m)`}
                </span>
                <ClockIcon className="size-3.5 text-warning" />
              </div>
              <div
                className={cn(
                  "mt-2 text-2xl font-bold tabular-nums",
                  report.kpis.latestEraStallRatePct <= 10
                    ? "text-success"
                    : report.kpis.latestEraStallRatePct >= 25
                      ? "text-warning"
                      : "text-foreground",
                )}
              >
                {`${report.kpis.latestEraStallRatePct.toFixed(0)}%`}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {report.kpis.latestEraHasOverlay
                  ? gt`${report.kpis.latestEraSizeKb.toFixed(1)} KB SOUL + overlay`
                  : gt`${report.kpis.latestEraSizeKb.toFixed(1)} KB SOUL`}
              </p>
            </div>
          </div>

          <SoulEraBarChart eras={report.eras} hovered={hovered} onHover={setHovered} />

          <div className="rounded-xl border border-border/70 bg-card/70 p-4">
            <div className="mb-3">
              <h3 className="text-sm font-semibold text-foreground">
                {gt`SOUL.md Blame Breakdown`}
                {` (${report.totalTasks})`}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {gt`Grouped by actual loaded SOUL.md content in each Codex session and classified automatically by era boundaries.`}
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-170 border-collapse text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-border/70 text-2xs font-medium text-muted-foreground">
                    <th className="py-2 pe-3">{gt`Era & Key Commits`}</th>
                    <th className="py-2 px-2 text-right">{gt`Size`}</th>
                    <th className="py-2 px-2 text-right">{gt`n`}</th>
                    <th className="py-2 px-2 text-right">{gt`Med`}</th>
                    <th className="py-2 px-2 text-right">{gt`Tools`}</th>
                    <th className="py-2 px-2 text-right">{gt`>15m`}</th>
                    <th className="py-2 px-2 text-right">{gt`User Corr`}</th>
                    <th className="py-2 px-2 text-right">{gt`Conf`}</th>
                    <th className="py-2 ps-3">{gt`Verdict`}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {report.eras.map((era) => (
                    <tr key={era.id} className="hover:bg-muted/30">
                      <td className="py-2.5 pe-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-foreground">
                            {gt`Era ${era.index}`}
                          </span>
                          <code className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                            {era.commitRange}
                          </code>
                        </div>
                        <div className="mt-0.5 text-2xs text-muted-foreground">
                          {gt`${era.shortLabel} · ${era.dateRange} · ${era.commitsCount} commits`}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right text-muted-foreground">
                        {formatSizeRange(era.minBytes, era.maxBytes)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-medium text-foreground">
                        {era.taskCount}
                      </td>
                      <td className="py-2.5 px-2 text-right font-semibold text-foreground">
                        {era.taskCount > 0 ? formatMinutes(era.medianSec) : "-"}
                      </td>
                      <td className="py-2.5 px-2 text-right text-muted-foreground">
                        {era.taskCount > 0 ? era.avgTools.toFixed(1) : "-"}
                      </td>
                      <td className="py-2.5 px-2 text-right text-muted-foreground">
                        {era.taskCount > 0 ? `${era.stallRatePct.toFixed(0)}%` : "-"}
                      </td>
                      <td className="py-2.5 px-2 text-right text-muted-foreground">
                        {era.taskCount > 0 ? `${era.userCorrectionRatePct.toFixed(0)}%` : "-"}
                      </td>
                      <td className="py-2.5 px-2 text-right text-muted-foreground">
                        {`${era.decisionConfidence.toFixed(0)}%`}
                      </td>
                      <td className="py-2.5 ps-3">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium",
                            verdictPillClasses(era.verdictTone),
                          )}
                        >
                          <VerdictIcon tone={era.verdictTone} />
                          {era.verdict}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
