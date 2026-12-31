import { useAtomValue } from "@effect/atom-react";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UsageCatchResetSettings } from "@t3tools/contracts/settings";
import type { GroupSpendEntry, ThreadSpend } from "@t3tools/contracts/usage";
import { Link } from "@tanstack/react-router";
import { isGroupPauseActive } from "@t3tools/shared/groupPolicy";
import {
  type CatchResetBudget,
  computeBurnPieGeometry,
  computeCatchResetBudget,
  reconcileRoundedPercentages,
} from "@t3tools/shared/limitCatchReset";
import type { LimitForecast, UsageSpan } from "@t3tools/shared/limitForecast";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitPool,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import {
  computeSubscriptionWindowCost,
  resolveSubscriptionMonthlyPriceUsd,
} from "@t3tools/shared/usageQuotaEfficiency";
import { useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, BarChart3Icon, ChevronDownIcon, RefreshCwIcon } from "lucide-react";
import { useId, useState } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { formatRate } from "~/components/usage/UsageLimitChart";
import { forecastWindow, mainWindow } from "~/components/usage/UsageLimitPool";
import { useLimitUsage } from "~/components/usage/useLimitUsage";
import {
  DEFAULT_LIMITS_VIEW,
  readUsagePagePreferences,
  saveUsagePagePreferences,
} from "~/components/usage/usagePagePreferences";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useLimitHistory } from "~/state/limitHistory";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { BurnPie, TONE_TEXT_CLASS } from "./BurnPie";

const MINUTE_MS = 60_000;
const EMPTY_USAGE: readonly UsageSpan[] = [];

const RUPIAH = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

function resolveLocalTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export interface CatchResetGroupRef {
  readonly groupId: string;
  readonly name: string;
  readonly threadIds: ReadonlyArray<ThreadId>;
}

export interface CatchResetPoolSummary {
  readonly pool: LimitPool;
  readonly label: string;
  readonly window: LimitPoolWindow;
  readonly forecast: LimitForecast;
  readonly budget: CatchResetBudget;
  readonly burnPerHourPct: number;
  readonly resetsAtMs: number | null;
}

export interface CatchResetSnapshot {
  readonly pools: readonly CatchResetPoolSummary[];
  readonly binding: CatchResetPoolSummary | null;
}

function resolveEarliestResetMs(window: LimitPoolWindow, forecast: LimitForecast): number | null {
  if (forecast.nextReset && Number.isFinite(forecast.nextReset.at)) {
    return forecast.nextReset.at;
  }
  let earliest: number | null = null;
  for (const member of window.members) {
    if (!member.window.resetsAt) continue;
    const parsed = Date.parse(member.window.resetsAt);
    if (!Number.isFinite(parsed)) continue;
    if (earliest === null || parsed < earliest) earliest = parsed;
  }
  return earliest;
}

function resolveWindowDurationMs(window: LimitPoolWindow): number | null {
  for (const member of window.members) {
    if (member.window.windowDurationMins && member.window.windowDurationMins > 0) {
      return member.window.windowDurationMins * MINUTE_MS;
    }
  }
  return null;
}

function formatSignedPercent(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${rounded}%`;
  return `${rounded}%`;
}

function formatResetDate(epochMs: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(epochMs);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(epochMs);
  }
}

export function buildBurnPieTooltip(summary: CatchResetPoolSummary): string {
  const remaining = Math.round(summary.budget.remainingPct);
  const parts = [`${summary.label} (${summary.window.label}): ${remaining}% left`];
  if (summary.budget.surplusPct !== null) {
    const delta = Math.round(summary.budget.surplusPct);
    parts.push(delta >= 0 ? `+${delta}% vs floor` : `${delta}% vs floor`);
  }
  parts.push(`Safe today: ${Math.round(summary.budget.safeTodayPct)}%`);
  return parts.join(" · ");
}

export function buildCatchResetSnapshot(input: {
  readonly presentations: Parameters<typeof collectLimitAccounts>[0];
  readonly historyOf: ReturnType<typeof useLimitHistory>;
  readonly now: number;
  readonly usageByDriver?: ReadonlyMap<LimitPool["driver"], readonly UsageSpan[]> | undefined;
  readonly catchResetSettings?: UsageCatchResetSettings | undefined;
}): CatchResetSnapshot {
  const accounts = collectLimitAccounts(input.presentations);
  if (accounts.length === 0) return { pools: [], binding: null };

  const pools = collectLimitPools(accounts, input.now);
  const summaries: CatchResetPoolSummary[] = [];

  for (const pool of pools) {
    const window = mainWindow(pool, DEFAULT_LIMITS_VIEW.window);
    if (!window) continue;
    const usage = input.usageByDriver?.get(pool.driver) ?? EMPTY_USAGE;
    const { forecast } = forecastWindow(
      window,
      usage,
      input.historyOf,
      input.now,
      DEFAULT_LIMITS_VIEW,
    );
    const { forecast: shortForecast } = forecastWindow(window, usage, input.historyOf, input.now, {
      ...DEFAULT_LIMITS_VIEW,
      burnHours: 1,
    });
    const capacity = Math.max(forecast.capacity, 1);
    const scale = capacity / 100;
    const remainingPct = (forecast.current / capacity) * 100;
    const burnPerHourPct = forecast.burnPerHour / scale;
    const shortBurnPerHourPct = shortForecast.burnPerHour / scale;
    const resetsAtMs = resolveEarliestResetMs(window, forecast);
    const windowDurationMs = resolveWindowDurationMs(window);
    let sampleCount = 0;
    for (const member of window.members) {
      sampleCount += input.historyOf(member.account.key, member.window.id).length;
    }

    const budget = computeCatchResetBudget({
      remainingPct,
      nowMs: input.now,
      resetsAtMs,
      windowDurationMs,
      velocityPctPerHr5m: shortBurnPerHourPct,
      velocityPctPerHr1h: burnPerHourPct,
      ...(input.catchResetSettings
        ? {
            activeWeekdays: input.catchResetSettings.activeWeekdays,
            reservePct: input.catchResetSettings.reservePercent,
            timeZone: input.catchResetSettings.timeZone,
          }
        : {}),
      ...(sampleCount > 0 ? { sampleCount } : {}),
    });

    const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
    summaries.push({
      pool,
      label,
      window,
      forecast,
      budget,
      burnPerHourPct,
      resetsAtMs,
    });
  }

  if (summaries.length === 0) return { pools: [], binding: null };

  // Constraining pool: largest deficit first, then smallest safeTodayPct, then lowest remainingPct.
  const sorted = [...summaries].sort(
    (a, b) =>
      b.budget.deficitPct - a.budget.deficitPct ||
      a.budget.safeTodayPct - b.budget.safeTodayPct ||
      a.budget.remainingPct - b.budget.remainingPct,
  );
  return { pools: sorted, binding: sorted[0]! };
}

/** Lightweight summary hook (zero extra RPCs when popover is closed). */
export function useCatchResetSummary(
  catchResetSettings?: UsageCatchResetSettings | undefined,
): CatchResetSnapshot {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const historyOf = useLimitHistory();
  const now = Date.parse(useNowMinute());
  return buildCatchResetSnapshot({ presentations, historyOf, now, catchResetSettings });
}

function deltaToneClass(budget: CatchResetBudget): string {
  if (budget.deficitPct > 15 || budget.remainingPct <= 5) return "text-destructive-foreground";
  if (budget.deficitPct > 0 || budget.remainingPct <= 15) return "text-warning-foreground";
  if (budget.surplusPct !== null && budget.surplusPct > 5) return "text-success-foreground";
  return "text-info-foreground";
}

export function summarizeGroupPeriod(
  period: ThreadSpend["today"],
  overrides: Readonly<Record<string, number>>,
  usdToIdrRate: number,
): { readonly percent: number; readonly idr: number | null; readonly partial: boolean } {
  let percent = 0;
  let idr = 0;
  let priced = 0;
  for (const share of period.shares) {
    percent += share.percent;
    const monthlyUsd =
      resolveSubscriptionMonthlyPriceUsd({ provider: share.provider, overrides })?.monthlyUsd ??
      share.monthlyUsd;
    if (monthlyUsd === null) continue;
    const cost = computeSubscriptionWindowCost({
      monthlyUsd,
      windowKind: share.window,
      percentUsed: 100,
      scale: "per_100_percent",
      usdToIdrRate,
    });
    if (!cost) continue;
    idr += (cost.costIdrAtScale * share.percent) / 100;
    priced += 1;
  }
  return {
    percent,
    idr: priced > 0 ? idr : null,
    partial: period.partial || priced < period.shares.length,
  };
}

export function WorkdayFloorBar({
  summary,
  now,
}: {
  readonly summary: CatchResetPoolSummary;
  readonly now: number;
}) {
  const rawId = useId();
  const hatchId = `catch-reset-bar-hatch-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const { budget } = summary;
  const geometry = computeBurnPieGeometry({
    remainingPct: budget.remainingPct,
    predictedRemainAtResetPct: budget.predictedRemainAtResetPct,
    floorPct: budget.floorPct,
  });
  const m = useMessages();
  const gt = useGT();
  const remainingW = Math.max(0, Math.min(100, budget.remainingPct));
  const drainStart = Math.max(0, Math.min(remainingW, budget.predictedRemainAtResetPct));
  const drainW = Math.max(0, remainingW - drainStart);
  const fillClass =
    geometry.tone === "surplus"
      ? "bg-success/85"
      : geometry.tone === "healthy"
        ? "bg-info/85"
        : geometry.tone === "warn"
          ? "bg-warning/85"
          : "bg-destructive/85";

  return (
    <div className="space-y-2 border-b border-border/60 pb-3">
      <div className="flex items-center gap-2.5">
        <BurnPie
          remainingPct={budget.remainingPct}
          predictedRemainAtResetPct={budget.predictedRemainAtResetPct}
          floorPct={budget.floorPct}
          size={32}
          title={buildBurnPieTooltip(summary)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-xs font-medium text-foreground">
              {gt`Safe today`} · {summary.label}
            </span>
            <span className="shrink-0 text-sm font-semibold text-foreground tabular-nums">
              {Math.round(budget.safeTodayPct)}%
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
            <span>
              {budget.surplusPct !== null ? (
                <span className={cn("font-medium", deltaToneClass(budget))}>
                  {formatSignedPercent(budget.surplusPct)}
                </span>
              ) : (
                gt`Floor n/a`
              )}{" "}
              {budget.floorMode === "workday"
                ? gt`vs workday floor`
                : budget.floorMode === "linear"
                  ? gt`vs linear floor`
                  : null}
            </span>
            <span>
              {summary.resetsAtMs !== null
                ? summary.resetsAtMs > now
                  ? formatResetDate(summary.resetsAtMs, budget.timeZone)
                  : gt`resets now`
                : formatDuration(0, m)}
            </span>
          </div>
        </div>
      </div>

      <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-foreground/10">
        <div
          className={cn("absolute inset-y-0 left-0 rounded-full", fillClass)}
          style={{ width: `${remainingW}%` }}
        />
        {drainW > 0.2 ? (
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-y-0 h-full"
            style={{ left: `${drainStart}%`, width: `${drainW}%` }}
            preserveAspectRatio="none"
          >
            <defs>
              <pattern
                id={hatchId}
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="6"
                  stroke="currentColor"
                  className="text-foreground/45"
                  strokeWidth="2"
                />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${hatchId})`} />
          </svg>
        ) : null}
        {budget.floorPct !== null ? (
          <span
            aria-hidden
            data-testid="catch-reset-floor-needle"
            className="pointer-events-none absolute -inset-y-px w-0.5 -translate-x-1/2 rounded-full bg-white ring-1 ring-foreground/35"
            style={{ left: `${Math.max(0, Math.min(100, budget.floorPct))}%` }}
          />
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
        <span>
          {Math.round(budget.remainingPct)}% {gt`left`}
          {budget.floorPct !== null ? ` · ${gt`floor`} ${Math.round(budget.floorPct)}%` : null}
        </span>
        <span>
          {budget.isRolloverPending
            ? gt`Rollover pending`
            : budget.isInactiveDay
              ? gt`Inactive day`
              : budget.isWarming
                ? gt`Warming velocity`
                : `${gt`Reset est.`} ${Math.round(budget.predictedRemainAtResetPct)}%`}
        </span>
      </div>
    </div>
  );
}

function GroupSpendContent({
  environmentId,
  groups,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly groups: readonly CatchResetGroupRef[];
  readonly now: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [windowKey, setWindowKey] = useState<"sevenDays" | "today">("sevenDays");
  const rate = useClientSettings((s) => s.usageUsdToIdrRate);
  const overrides = useClientSettings((s) => s.usageSubscriptionPricesUsd);
  const threadGroupPolicies = useEnvironmentSettings(
    environmentId,
    (settings) => settings.threadGroupPolicies,
  );
  const allowed = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);

  const timeZone = resolveLocalTimeZone();
  const queryInput = allowed
    ? serverEnvironment.groupSpend({
        environmentId,
        input: {
          timeZone,
          groups: groups.map((group) => ({
            groupId: ThreadGroupId.make(group.groupId),
            threadIds: group.threadIds,
          })),
        },
      })
    : null;

  const query = useEnvironmentQuery(queryInput, messages);

  const nameByGroupId = new Map(groups.map((group) => [group.groupId, group.name] as const));
  const entries: readonly GroupSpendEntry[] = query.data?.entries ?? [];
  const rows = entries
    .map((entry) => {
      const stats = summarizeGroupPeriod(entry.spend[windowKey], overrides, rate);
      return {
        groupId: entry.groupId,
        name: nameByGroupId.get(entry.groupId) ?? entry.groupId,
        ...stats,
      };
    })
    .filter((row) => row.percent > 0)
    .sort((a, b) => b.percent - a.percent);
  const totalPct = rows.reduce((sum, row) => sum + row.percent, 0);
  const roundedShares = reconcileRoundedPercentages(rows.map((row) => row.percent));

  return (
    <div className="space-y-2 pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
          {gt`Group burn share`}
        </span>
        <div className="flex items-center gap-0.5 rounded-md bg-muted/60 p-0.5">
          {(["today", "sevenDays"] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setWindowKey(key)}
              className={cn(
                "cursor-pointer rounded px-1.5 py-0.5 text-2xs font-medium tabular-nums transition-colors",
                windowKey === key
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {key === "today" ? gt`24h` : gt`7d`}
            </button>
          ))}
        </div>
      </div>

      {!allowed ? (
        <p className="text-2xs text-muted-foreground">{gt`Spend attribution unavailable`}</p>
      ) : query.error ? (
        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span>{gt`Could not load group spend`}</span>
          <Button variant="ghost" size="xs" onClick={query.refresh}>
            <RefreshCwIcon aria-hidden className="size-3" />
            {gt`Retry`}
          </Button>
        </div>
      ) : !query.data ? (
        <p className="text-2xs text-muted-foreground">{gt`Loading group spend…`}</p>
      ) : rows.length === 0 ? (
        <p className="text-2xs text-muted-foreground">
          {gt`No recorded group quota changes in this window`}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {rows.slice(0, 6).map((row, index) => {
            const shareOfTotal = totalPct > 0 ? (row.percent / totalPct) * 100 : 0;
            const roundedShare = roundedShares[index] ?? 0;
            const policy = threadGroupPolicies[row.groupId];
            const pauseMode = isGroupPauseActive(policy, now) ? (policy?.pausedMode ?? null) : null;
            return (
              <li key={row.groupId} className="space-y-0.5 text-2xs tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">{row.name}</span>
                    {pauseMode === "block" ? (
                      <span className="shrink-0 rounded bg-destructive/15 px-1 py-px text-3xs font-medium text-destructive-foreground">
                        {gt`Paused`}
                      </span>
                    ) : pauseMode === "throttle" ? (
                      <span className="shrink-0 rounded bg-warning/15 px-1 py-px text-3xs font-medium text-warning-foreground">
                        {gt`Throttled`}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {roundedShare}%
                    {row.idr !== null && row.idr >= 1 ? ` · ≈${RUPIAH.format(row.idr)}` : null}
                    {row.partial ? " *" : null}
                  </span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
                  <div
                    className="h-full rounded-full bg-info/80"
                    style={{ width: `${Math.max(2, Math.min(100, shareOfTotal))}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function GroupSpendSection({
  environmentId,
  groups,
  now,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly groups: readonly CatchResetGroupRef[];
  readonly now: number;
}) {
  if (groups.length === 0 || environmentId === null) return null;
  return <GroupSpendContent environmentId={environmentId} groups={groups} now={now} />;
}

function CatchResetHudPanel({
  environmentId,
  environmentIds,
  groups,
  catchResetSettings,
  onClose,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly environmentIds: ReadonlySet<EnvironmentId> | null;
  readonly groups: readonly CatchResetGroupRef[];
  readonly catchResetSettings?: UsageCatchResetSettings | undefined;
  readonly onClose: () => void;
}) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const historyOf = useLimitHistory();
  const usageByDriver = useLimitUsage(environmentIds);
  const now = Date.parse(useNowMinute());
  const m = useMessages();
  const gt = useGT();
  const { pools, binding } = buildCatchResetSnapshot({
    presentations,
    historyOf,
    now,
    usageByDriver,
    catchResetSettings,
  });

  if (!binding) {
    return (
      <p className="text-xs text-muted-foreground">
        {gt`No enabled provider quota windows reported.`}
      </p>
    );
  }

  return (
    <div className="flex flex-col text-xs">
      <WorkdayFloorBar summary={binding} now={now} />

      <div className="space-y-1.5 border-b border-border/60 py-3">
        <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
          {gt`Active pools`}
        </p>
        <ul className="space-y-1.5">
          {pools.map((entry) => {
            const geometry = computeBurnPieGeometry({
              remainingPct: entry.budget.remainingPct,
              predictedRemainAtResetPct: entry.budget.predictedRemainAtResetPct,
              floorPct: entry.budget.floorPct,
            });
            return (
              <li
                key={`${entry.pool.driver}:${entry.window.id}`}
                className="flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1.5 tabular-nums"
              >
                <ProviderInstanceIcon
                  driverKind={entry.pool.driver}
                  displayName={entry.label}
                  iconClassName="size-3.5 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {entry.label}
                </span>
                <BurnPie
                  remainingPct={entry.budget.remainingPct}
                  predictedRemainAtResetPct={entry.budget.predictedRemainAtResetPct}
                  floorPct={entry.budget.floorPct}
                  size={14}
                  title={buildBurnPieTooltip(entry)}
                />
                <span className={cn("w-9 text-right font-medium", TONE_TEXT_CLASS[geometry.tone])}>
                  {Math.round(entry.budget.remainingPct)}%
                </span>
                <span className="w-12 text-right text-2xs text-muted-foreground">
                  {formatRate(entry.burnPerHourPct, "en-US")}%/h
                </span>
                <span className="w-11 text-right text-2xs text-muted-foreground">
                  {entry.resetsAtMs !== null
                    ? entry.resetsAtMs > now
                      ? formatDuration(entry.resetsAtMs - now, m)
                      : gt`now`
                    : "n/a"}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <GroupSpendSection environmentId={environmentId} groups={groups} now={now} />

      <div className="mt-3 border-t border-border/60 pt-2.5">
        <Link
          to="/usage"
          data-testid="catch-reset-open-group-analytics"
          onClick={() => {
            saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "groups" });
            onClose();
          }}
          className="flex h-7 w-full items-center justify-between gap-2 rounded-md border border-border/60 bg-background/60 px-2.5 text-xs font-medium text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <BarChart3Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{gt`Group analytics`}</span>
          </span>
          <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </Link>
      </div>
    </div>
  );
}

export interface CatchResetHudProps {
  readonly environmentId: EnvironmentId | null;
  readonly environmentIds: ReadonlySet<EnvironmentId> | null;
  readonly groups: readonly CatchResetGroupRef[];
  readonly catchResetSettings?: UsageCatchResetSettings | undefined;
  readonly snapshot?: CatchResetSnapshot | undefined;
  readonly className?: string | undefined;
}

/**
 * Razor-thin sidebar quota pill that opens the Catch-Reset Forecast HUD popover.
 * Renders nothing when no enabled provider quota windows are present.
 */
export function CatchResetHud({
  environmentId,
  environmentIds,
  groups,
  catchResetSettings,
  snapshot: providedSnapshot,
  className,
}: CatchResetHudProps) {
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const fallbackSnapshot = useCatchResetSummary(providedSnapshot ? undefined : catchResetSettings);
  const snapshot = providedSnapshot ?? fallbackSnapshot;
  const binding = snapshot.binding;

  if (!binding) return null;

  const { budget } = binding;
  const delta = budget.surplusPct !== null ? formatSignedPercent(budget.surplusPct) : null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid="catch-reset-hud-trigger"
            className={cn(
              "mt-1 flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/50 bg-sidebar-row-hover/60 px-2 text-2xs font-medium text-sidebar-foreground/90 outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              className,
            )}
          />
        }
        aria-label={buildBurnPieTooltip(binding)}
      >
        <BurnPie
          remainingPct={budget.remainingPct}
          predictedRemainAtResetPct={budget.predictedRemainAtResetPct}
          floorPct={budget.floorPct}
          size={14}
        />
        <span className="min-w-0 flex-1 truncate text-left">{binding.label}</span>
        <span className="shrink-0 font-semibold text-foreground tabular-nums">
          {Math.round(budget.remainingPct)}%
        </span>
        {delta ? (
          <span
            className={cn(
              "shrink-0 rounded px-1 py-px text-3xs font-semibold tabular-nums",
              budget.deficitPct > 15
                ? "bg-destructive/15 text-destructive-foreground"
                : budget.deficitPct > 0
                  ? "bg-warning/15 text-warning-foreground"
                  : "bg-success/15 text-success-foreground",
            )}
          >
            {delta}
          </span>
        ) : (
          <span className="shrink-0 text-3xs text-muted-foreground">{gt`quota`}</span>
        )}
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 text-icon-muted", open && "rotate-180")}
        />
      </PopoverTrigger>
      <PopoverPopup align="start" side="bottom" sideOffset={6} width="md" padding="compact">
        <div className="px-3 py-1">
          {open ? (
            <CatchResetHudPanel
              environmentId={environmentId}
              environmentIds={environmentIds}
              groups={groups}
              catchResetSettings={catchResetSettings}
              onClose={() => setOpen(false)}
            />
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
