import {
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type EnvironmentId,
  type ProviderDriverKind,
  type QuotaModelTokenEfficiency,
  type QuotaModelWindowEfficiency,
  type QuotaTokenEfficiency,
  type QuotaTokenEfficiencyComparison,
  type UsageProviderKind,
  type UsageQuotaCycle,
  type UsageQuotaHistory,
  type UsageQuotaWindowEfficiency,
  type UsageSummary,
} from "@t3tools/contracts";
import {
  buildUsageComparisonSummary,
  computeComparisonWindows,
  computeMetricDelta,
  formatUsageDayInTimeZone,
  intersectHealthyEnvironments,
  localDayEndMs,
  localDayStartMs,
  shiftUsageDay,
  type ComparableEnvironmentInput,
  type EnvironmentIntersectionResult,
  type UsageComparisonBaselineMode,
  type UsageComparisonPreset,
  type UsageComparisonSpec,
  type UsageComparisonSummary,
  type UsageComparisonTodayMode,
  type UsageComparisonWindowsResult,
  type UsageDayRange,
  type UsageMetricDelta,
} from "@t3tools/shared/usageCompare";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type {
  LimitAccount,
  LimitPresentations,
  LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  compareQuotaTokenEfficiency,
  selectModelTokenEfficiency,
  selectProviderWindowEfficiencies,
  selectWindowTokenEfficiencies,
  type QuotaEfficiencyTargetLookup,
  type ResolvedQuotaModelEfficiency,
} from "@t3tools/shared/usageQuotaEfficiency";
import { mergeUsage, type DailyTotals, type MergedUsage } from "@t3tools/shared/usageMerge";

import type { UsageChartDay, UsageChartMetric } from "./usageChartData";

export type MobileComparePreset = "off" | UsageComparisonPreset;

export interface MobileCompareControlState {
  readonly preset: MobileComparePreset;
  readonly todayMode: UsageComparisonTodayMode;
  readonly completedDaysOnly: boolean;
  readonly customRange: UsageDayRange;
  readonly baselineMode: UsageComparisonBaselineMode;
  readonly customBaseline: UsageDayRange;
}

export interface ComparisonEnvironmentInput extends ComparableEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isConnected: boolean;
  readonly canReadDiagnostics: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly summary: UsageSummary | null;
}

export interface EvaluatedUsageComparison {
  readonly windows: UsageComparisonWindowsResult;
  readonly intersection: EnvironmentIntersectionResult<
    ComparisonEnvironmentInput,
    ComparisonEnvironmentInput
  >;
  readonly currentMerged: MergedUsage;
  readonly baselineMerged: MergedUsage;
  readonly comparison: UsageComparisonSummary;
  readonly comparableCount: number;
  readonly totalCount: number;
  readonly excludedLabels: readonly string[];
  readonly hasComparableEnvironments: boolean;
}

export interface PairedChartBucket {
  readonly index: number;
  readonly current: UsageChartDay | null;
  readonly baseline: UsageChartDay | null;
}

export interface PairedChartSeries {
  readonly buckets: readonly PairedChartBucket[];
  readonly peak: number;
  readonly hasActivity: boolean;
}

export interface CompareTotalCell {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly baselineValue?: string | undefined;
  readonly detail: string;
  readonly delta?: UsageMetricDelta | undefined;
}

export function createInitialCompareState(
  nowMs: number,
  timeZone: string,
): MobileCompareControlState {
  const today = formatUsageDayInTimeZone(nowMs, timeZone);
  const weekAgo = shiftUsageDay(today, -6);
  const prevEnd = shiftUsageDay(weekAgo, -1);
  const prevStart = shiftUsageDay(prevEnd, -6);
  return {
    preset: "off",
    todayMode: "elapsed",
    completedDaysOnly: false,
    customRange: { sinceDay: weekAgo, untilDay: today },
    baselineMode: "previous",
    customBaseline: { sinceDay: prevStart, untilDay: prevEnd },
  };
}

export function toComparisonSpec(state: MobileCompareControlState): UsageComparisonSpec | null {
  if (state.preset === "off") return null;
  return {
    preset: state.preset,
    todayMode: state.todayMode,
    completedDaysOnly: state.completedDaysOnly,
    customRange: state.customRange,
    baselineMode: state.baselineMode,
    customBaseline: state.customBaseline,
  };
}

export function resolveMobileComparisonWindows(
  state: MobileCompareControlState,
  nowMs: number,
  timeZone: string,
): UsageComparisonWindowsResult | null {
  const spec = toComparisonSpec(state);
  return spec === null ? null : computeComparisonWindows(spec, nowMs, timeZone);
}

export function shiftDayRangeEdge(
  range: UsageDayRange,
  edge: "sinceDay" | "untilDay",
  deltaDays: number,
  maxDay?: UsageDay,
): UsageDayRange {
  const shifted = shiftUsageDay(range[edge], deltaDays);
  const bounded = maxDay !== undefined && shifted > maxDay ? maxDay : shifted;
  if (edge === "sinceDay") {
    return bounded <= range.untilDay
      ? { sinceDay: bounded, untilDay: range.untilDay }
      : { sinceDay: bounded, untilDay: bounded };
  }
  return bounded >= range.sinceDay
    ? { sinceDay: range.sinceDay, untilDay: bounded }
    : { sinceDay: bounded, untilDay: bounded };
}

function toComparableInput(env: ComparisonEnvironmentInput): ComparisonEnvironmentInput {
  return {
    ...env,
    healthy: env.isConnected && env.canReadDiagnostics && env.error === null,
    loading: env.isPending && env.summary === null,
  };
}

export function evaluateUsageComparison(input: {
  readonly windows: UsageComparisonWindowsResult;
  readonly environmentsA: readonly ComparisonEnvironmentInput[];
  readonly environmentsB: readonly ComparisonEnvironmentInput[];
  readonly contractVersion?: number;
}): EvaluatedUsageComparison {
  const contractVersion = input.contractVersion ?? USAGE_CONTRACT_VERSION;
  const comparableInputsA = input.environmentsA.map(toComparableInput);
  const comparableInputsB = input.environmentsB.map(toComparableInput);
  const intersection = intersectHealthyEnvironments(comparableInputsA, comparableInputsB);

  const labelById = new Map<EnvironmentId, string>();
  for (const env of [...input.environmentsA, ...input.environmentsB]) {
    if (!labelById.has(env.environmentId)) labelById.set(env.environmentId, env.label);
  }
  const excludedLabels = intersection.excludedIds.map((id) => labelById.get(id) ?? String(id));

  const currentMerged = mergeUsage(
    intersection.comparableA.flatMap((env) =>
      env.summary === null
        ? []
        : [{ environmentId: env.environmentId, label: env.label, summary: env.summary }],
    ),
    contractVersion,
  );
  const baselineMerged = mergeUsage(
    intersection.comparableB.flatMap((env) =>
      env.summary === null
        ? []
        : [{ environmentId: env.environmentId, label: env.label, summary: env.summary }],
    ),
    contractVersion,
  );

  const hasComparableEnvironments = intersection.comparableIds.length > 0;
  const comparison = hasComparableEnvironments
    ? buildUsageComparisonSummary(currentMerged, baselineMerged, input.windows)
    : buildUnavailableComparisonSummary(currentMerged, input.windows);

  return {
    windows: input.windows,
    intersection,
    currentMerged,
    baselineMerged,
    comparison,
    comparableCount: intersection.comparableIds.length,
    totalCount: new Set([
      ...input.environmentsA.map((e) => e.environmentId),
      ...input.environmentsB.map((e) => e.environmentId),
    ]).size,
    excludedLabels,
    hasComparableEnvironments,
  };
}

function buildUnavailableComparisonSummary(
  currentMerged: MergedUsage,
  windows: UsageComparisonWindowsResult,
): UsageComparisonSummary {
  const opts = {
    spanDaysA: windows.spanDaysA,
    spanDaysB: windows.spanDaysB,
    isUnequalSpan: windows.isUnequalSpan,
    unavailable: true,
  } as const;
  return {
    windows,
    costUsd: computeMetricDelta(currentMerged.costUsd, null, "currency", opts),
    totalTokens: computeMetricDelta(currentMerged.totalTokens, null, "tokens", opts),
    uncachedInputTokens: computeMetricDelta(
      currentMerged.uncachedInputTokens,
      null,
      "tokens",
      opts,
    ),
    cachedInputTokens: computeMetricDelta(currentMerged.cachedInputTokens, null, "tokens", opts),
    cacheCreationTokens: computeMetricDelta(
      currentMerged.cacheCreationTokens,
      null,
      "tokens",
      opts,
    ),
    outputTokens: computeMetricDelta(currentMerged.outputTokens, null, "tokens", opts),
    reasoningTokens: computeMetricDelta(currentMerged.reasoningTokens, null, "tokens", opts),
    records: computeMetricDelta(currentMerged.records, null, "count", opts),
    sessions: computeMetricDelta(currentMerged.sessions, null, "count", opts),
    cacheHitRatePercent: computeMetricDelta(null, null, "percent", opts),
    cacheSavingsUsd: computeMetricDelta(
      currentMerged.costQuality.cacheSavingsUsd,
      null,
      "currency",
      opts,
    ),
    mixedUnpricedWarning: false,
    providers: [],
    models: [],
  };
}

const CHART_PROVIDER_ORDER: readonly UsageProviderKind[] = [
  "codex",
  "claude",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "muse",
];

function buildPureChartDays(
  days: readonly string[],
  daily: readonly DailyTotals[],
  metric: UsageChartMetric,
): readonly UsageChartDay[] {
  const byDay = new Map(daily.map((totals) => [totals.day, totals]));
  return days.map((day) => {
    const totals = byDay.get(day);
    const values = CHART_PROVIDER_ORDER.map((provider) => {
      const entry = totals?.byProvider.get(provider);
      const value = entry === undefined ? 0 : metric === "cost" ? entry.costUsd : entry.totalTokens;
      return { provider, value };
    });
    return {
      day,
      values,
      total: values.reduce((sum, entry) => sum + entry.value, 0),
    };
  });
}

export function buildPairedChartSeries(input: {
  readonly daysA: readonly string[];
  readonly dailyA: readonly DailyTotals[];
  readonly daysB?: readonly string[] | undefined;
  readonly dailyB?: readonly DailyTotals[] | undefined;
  readonly metric: UsageChartMetric;
}): PairedChartSeries {
  const chartA = buildPureChartDays(input.daysA, input.dailyA, input.metric);
  const hasBaseline = input.daysB !== undefined && input.dailyB !== undefined;
  const chartB = hasBaseline
    ? buildPureChartDays(input.daysB, input.dailyB, input.metric)
    : ([] as readonly UsageChartDay[]);
  const len = Math.max(chartA.length, chartB.length);
  const buckets: PairedChartBucket[] = [];
  let peak = 0;
  let hasActivity = false;

  for (let index = 0; index < len; index += 1) {
    const current = chartA[index] ?? null;
    const baseline = hasBaseline ? (chartB[index] ?? null) : null;
    if (current !== null) {
      if (current.total > peak) peak = current.total;
      if (current.total > 0) hasActivity = true;
    }
    if (baseline !== null) {
      if (baseline.total > peak) peak = baseline.total;
      if (baseline.total > 0) hasActivity = true;
    }
    buckets.push({ index, current, baseline });
  }

  return { buckets, peak, hasActivity };
}

export function buildCompareTotalsCells(input: {
  readonly merged: MergedUsage;
  readonly baselineMerged?: MergedUsage | null | undefined;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly isPast24Hours: boolean;
  readonly locale: string;
  readonly unavailableLabel: string;
  readonly unpricedLabel: string;
  readonly labels: {
    readonly processedTokens: string;
    readonly cacheSavings: string;
    readonly cacheHit: string;
    readonly cachedInput: string;
    readonly uncachedInput: string;
    readonly output: string;
    readonly unpriced: string;
    readonly perActiveHour: (tokens: string) => string;
    readonly perActiveDay: (tokens: string) => string;
    readonly ratioRawCost: (ratio: string) => string;
    readonly vsFullRates: string;
    readonly ofObservedInput: (share: string) => string;
    readonly cacheWrites: (tokens: string) => string;
    readonly inclReasoning: (tokens: string) => string;
    readonly excludedFromCost: string;
    readonly ofTotalInput: string;
    readonly vsBaseline: (value: string) => string;
  };
}): readonly CompareTotalCell[] {
  const {
    merged,
    baselineMerged,
    comparison,
    isPast24Hours,
    locale,
    labels,
    unavailableLabel,
    unpricedLabel,
  } = input;
  const activePeriods = (isPast24Hours ? merged.hourly : merged.daily).filter(
    (period) => period.totalTokens > 0,
  ).length;
  const periodAverage = activePeriods === 0 ? 0 : merged.totalTokens / activePeriods;
  const observedInput = merged.uncachedInputTokens + merged.cachedInputTokens;
  const cachedShare = observedInput === 0 ? 0 : merged.cachedInputTokens / observedInput;

  const isComparing = comparison != null;
  const hasBaseline =
    isComparing && baselineMerged != null && comparison.costUsd.state !== "unavailable";
  const base = hasBaseline ? baselineMerged : null;

  const baseOrUnavailable = (formatted: string | null): string | undefined =>
    !isComparing ? undefined : labels.vsBaseline(formatted ?? unavailableLabel);

  const cacheSavingsUnpricedCurrent =
    comparison?.cacheSavingsUsd.state === "unpriced" && comparison.cacheSavingsUsd.current === null;
  const cacheSavingsUnpricedBaseline =
    comparison?.cacheSavingsUsd.state === "unpriced" &&
    comparison.cacheSavingsUsd.baseline === null;

  const ratioFormatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(merged.costUsd > 0 ? merged.costQuality.cacheSavingsUsd / merged.costUsd : 0);

  const cells: CompareTotalCell[] = [
    {
      id: "processedTokens",
      label: labels.processedTokens,
      value: formatTokens(merged.totalTokens, locale),
      baselineValue: baseOrUnavailable(base ? formatTokens(base.totalTokens, locale) : null),
      detail: isPast24Hours
        ? labels.perActiveHour(formatTokens(periodAverage, locale))
        : labels.perActiveDay(formatTokens(periodAverage, locale)),
      delta: comparison?.totalTokens,
    },
    {
      id: "cacheSavings",
      label: labels.cacheSavings,
      value: cacheSavingsUnpricedCurrent
        ? unpricedLabel
        : formatUsd(merged.costQuality.cacheSavingsUsd, locale),
      baselineValue: baseOrUnavailable(
        cacheSavingsUnpricedBaseline
          ? unpricedLabel
          : base
            ? formatUsd(base.costQuality.cacheSavingsUsd, locale)
            : null,
      ),
      detail:
        cacheSavingsUnpricedCurrent || merged.costUsd <= 0
          ? labels.vsFullRates
          : labels.ratioRawCost(ratioFormatted),
      delta: comparison?.cacheSavingsUsd,
    },
    {
      id: "cachedInput",
      label: labels.cachedInput,
      value: formatTokens(merged.cachedInputTokens, locale),
      baselineValue: baseOrUnavailable(base ? formatTokens(base.cachedInputTokens, locale) : null),
      detail: labels.ofObservedInput(formatPercent(cachedShare, undefined, locale)),
      delta: comparison?.cachedInputTokens,
    },
    {
      id: "uncachedInput",
      label: labels.uncachedInput,
      value: formatTokens(merged.uncachedInputTokens, locale),
      baselineValue: baseOrUnavailable(
        base ? formatTokens(base.uncachedInputTokens, locale) : null,
      ),
      detail: labels.cacheWrites(formatTokens(merged.cacheCreationTokens, locale)),
      delta: comparison?.uncachedInputTokens,
    },
    {
      id: "output",
      label: labels.output,
      value: formatTokens(merged.outputTokens, locale),
      baselineValue: baseOrUnavailable(base ? formatTokens(base.outputTokens, locale) : null),
      detail: labels.inclReasoning(formatTokens(merged.reasoningTokens, locale)),
      delta: comparison?.outputTokens,
    },
    {
      id: "unpriced",
      label: labels.unpriced,
      value: formatPercent(merged.costQuality.unpricedShare, undefined, locale),
      baselineValue: baseOrUnavailable(
        base ? formatPercent(base.costQuality.unpricedShare, undefined, locale) : null,
      ),
      detail: labels.excludedFromCost,
      delta: isComparing
        ? computeMetricDelta(
            merged.costQuality.unpricedShare * 100,
            base ? base.costQuality.unpricedShare * 100 : null,
            "percent",
            { unavailable: !hasBaseline },
          )
        : undefined,
    },
  ];

  if (isComparing && comparison) {
    const curHit = comparison.cacheHitRatePercent.current;
    const baseHit = comparison.cacheHitRatePercent.baseline;
    cells.splice(2, 0, {
      id: "cacheHit",
      label: labels.cacheHit,
      value: curHit === null ? unavailableLabel : formatPercent(curHit / 100, undefined, locale),
      baselineValue: baseOrUnavailable(
        baseHit === null ? null : formatPercent(baseHit / 100, undefined, locale),
      ),
      detail: labels.ofTotalInput,
      delta: comparison.cacheHitRatePercent,
    });
  }

  return cells;
}

export interface AccountQuotaScopeTarget {
  readonly environmentId: EnvironmentId;
  readonly scopeTargetKeys: ReadonlySet<string>;
}

export function collectScopeTargetsForAccount(
  presentations: LimitPresentations,
  account: LimitAccount,
): readonly AccountQuotaScopeTarget[] {
  const targets = new Map<EnvironmentId, Set<string>>();
  const addKey = (environmentId: EnvironmentId, key: string) => {
    let set = targets.get(environmentId);
    if (!set) {
      set = new Set();
      targets.set(environmentId, set);
    }
    set.add(key);
  };

  const normalizedEmail = account.email?.trim().toLowerCase();
  const fingerprint = account.limits.credentialFingerprint;

  for (const [environmentId, presentation] of presentations) {
    for (const provider of presentation.serverConfig?.providers ?? []) {
      if (!provider.enabled || provider.driver !== account.driver) continue;
      const matchesInstance =
        account.key === `${environmentId}:${provider.instanceId}` ||
        provider.usageLimits === account.limits ||
        (account.redeem !== null &&
          account.redeem.environmentId === environmentId &&
          "instanceId" in account.redeem.input &&
          account.redeem.input.instanceId === provider.instanceId);
      const matchesIdentity =
        (normalizedEmail !== undefined &&
          provider.auth.email?.trim().toLowerCase() === normalizedEmail) ||
        (fingerprint !== undefined && provider.usageLimits?.credentialFingerprint === fingerprint);
      if (matchesInstance || matchesIdentity) {
        addKey(environmentId, `provider:${provider.instanceId}`);
      }
    }

    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const srcAccount of source.accounts) {
        if (srcAccount.driver !== account.driver) continue;
        const matchesRedeem =
          account.redeem !== null &&
          account.redeem.environmentId === environmentId &&
          "sourceId" in account.redeem.input &&
          account.redeem.input.sourceId === source.id &&
          account.redeem.input.accountId === srcAccount.id;
        const matchesIdentity =
          (normalizedEmail !== undefined &&
            srcAccount.email?.trim().toLowerCase() === normalizedEmail) ||
          (fingerprint !== undefined &&
            srcAccount.usageLimits.credentialFingerprint === fingerprint) ||
          account.key.includes(`:${srcAccount.id}`);
        if (matchesRedeem || matchesIdentity) {
          addKey(environmentId, `usageLimitSource:${source.id}:${srcAccount.id}`);
        }
      }
      for (const quotaAccount of source.quotaAccounts ?? []) {
        if (
          quotaAccount.providerInstanceId &&
          account.key === `${environmentId}:${quotaAccount.providerInstanceId}`
        ) {
          addKey(environmentId, `provider:${quotaAccount.providerInstanceId}`);
        } else if (account.key.includes(`:${quotaAccount.id}`)) {
          addKey(environmentId, `usageLimitSource:${source.id}:${quotaAccount.id}`);
        }
      }
    }
  }

  return [...targets.entries()].map(([environmentId, scopeTargetKeys]) => ({
    environmentId,
    scopeTargetKeys,
  }));
}

export function filterAndSortQuotaCycles(
  cycles: readonly UsageQuotaCycle[],
  windowId: string,
  windowKind: LimitPoolWindow["kind"],
  scopeTargetKeys?: ReadonlySet<string>,
): readonly UsageQuotaCycle[] {
  return [...cycles]
    .filter(
      (cycle) =>
        cycle.windowId === windowId &&
        cycle.windowKind === windowKind &&
        (scopeTargetKeys === undefined ||
          scopeTargetKeys.size === 0 ||
          scopeTargetKeys.has(cycle.scopeTargetKey)),
    )
    .sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0) || b.id - a.id);
}

export function computeCycleUsedDelta(
  cycles: readonly UsageQuotaCycle[],
  index: number,
): UsageMetricDelta | null {
  const current = cycles[index];
  const previous = cycles[index + 1];
  if (!current || !previous) return null;
  if (
    current.accountScopeKey !== previous.accountScopeKey ||
    current.windowId !== previous.windowId
  ) {
    return null;
  }
  return computeMetricDelta(current.lastUsedPercent, previous.lastUsedPercent, "percent");
}

export function formatCycleRelativeAge(ageMs: number): {
  readonly unit: "now" | "m" | "h" | "d";
  readonly value: number;
} {
  const safeMs = Math.max(0, ageMs);
  if (safeMs < 60_000) return { unit: "now", value: 0 };
  const mins = Math.floor(safeMs / 60_000);
  if (mins < 60) return { unit: "m", value: mins };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { unit: "h", value: hours };
  return { unit: "d", value: Math.floor(hours / 24) };
}

export function formatCompactUsedPercent(usedPercent: number, locale?: string): string {
  const clamped = Math.max(0, Math.min(100, usedPercent));
  return new Intl.NumberFormat(locale === undefined || locale === "en" ? "en-US" : locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  }).format(clamped);
}

export function formatDeltaValueSummary(
  delta: UsageMetricDelta,
  locale: string,
  labels: {
    readonly newLabel: string;
    readonly unavailableLabel: string;
    readonly unpricedLabel: string;
    readonly perDaySuffix: (value: string) => string;
  },
): string {
  if (delta.state === "unavailable") return labels.unavailableLabel;
  if (delta.state === "unpriced") return labels.unpricedLabel;
  if (delta.kind === "percent") {
    if (delta.pp === null) return labels.unavailableLabel;
    const abs = new Intl.NumberFormat(locale === "en" ? "en-US" : locale, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
    }).format(Math.abs(delta.pp));
    if (Math.abs(delta.pp) < 0.05) return "0 pp";
    return delta.pp > 0 ? `+${abs} pp` : `-${abs} pp`;
  }
  if (delta.state === "new") {
    return labels.newLabel;
  }
  const activePct = delta.suppressRawTotalPct ? delta.dailyAvgPct : delta.pct;
  if (activePct === null || !Number.isFinite(activePct)) return labels.unavailableLabel;
  const rounded = Math.abs(activePct) < 0.05 ? 0 : activePct;
  const formattedPct =
    rounded === 0
      ? "0%"
      : `${rounded > 0 ? "+" : "-"}${new Intl.NumberFormat(locale === "en" ? "en-US" : locale, {
          minimumFractionDigits: 0,
          maximumFractionDigits: 1,
        }).format(Math.abs(rounded))}%`;
  return delta.suppressRawTotalPct ? labels.perDaySuffix(formattedPct) : formattedPct;
}

export function formatDeltaAbsoluteDiff(
  delta: UsageMetricDelta,
  locale: string,
  perDaySuffix: (value: string) => string,
): string | null {
  if (delta.state === "unavailable" || delta.state === "unpriced" || delta.kind === "percent") {
    return null;
  }
  const diff = delta.suppressRawTotalPct ? delta.dailyAvgDelta : delta.delta;
  if (diff === null || !Number.isFinite(diff) || diff === 0) return null;
  const sign = diff > 0 ? "+" : "-";
  const abs = Math.abs(diff);
  const formatted =
    delta.kind === "currency"
      ? `${sign}${formatUsd(abs, locale)}`
      : delta.kind === "tokens"
        ? `${sign}${formatTokens(abs, locale)}`
        : `${sign}${formatCount(abs, locale)}`;
  return delta.suppressRawTotalPct ? perDaySuffix(formatted) : formatted;
}

export function providerDisplayFallback(provider: UsageProviderKind): string {
  return provider;
}

export function sameComparisonEnvironments(
  left: readonly ComparisonEnvironmentInput[] | undefined,
  right: readonly ComparisonEnvironmentInput[] | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.environmentId !== b.environmentId ||
      a.isConnected !== b.isConnected ||
      a.canReadDiagnostics !== b.canReadDiagnostics ||
      a.isPending !== b.isPending ||
      a.error !== b.error ||
      a.summary !== b.summary
    ) {
      return false;
    }
  }
  return true;
}

export interface SettledComparisonSnapshot {
  readonly pairKey: string;
  readonly selectionKey: string;
  readonly currentEnvironments: readonly ComparisonEnvironmentInput[];
  readonly baselineEnvironments: readonly ComparisonEnvironmentInput[];
  readonly fullYesterdayEnvironments: readonly ComparisonEnvironmentInput[] | undefined;
  readonly evaluated: EvaluatedUsageComparison;
  readonly fullYesterdayMerged: MergedUsage | null;
}

export interface ComparisonDisplayState {
  readonly shown: EvaluatedUsageComparison | null;
  readonly fullYesterdayMerged: MergedUsage | null;
  readonly showingKept: boolean;
  readonly baselineLoading: boolean;
  readonly currentOnlyMerged: MergedUsage | null;
}

export function buildComparisonSelectionKey(
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
): string {
  if (selectedEnvironmentIds === null) return "*";
  return JSON.stringify([...selectedEnvironmentIds].sort());
}

export function buildComparisonPairKey(
  windows: UsageComparisonWindowsResult,
  selectionKey: string,
): string {
  return JSON.stringify([windows.current.input, windows.baseline.input, selectionKey]);
}

export function selectShownComparison(input: {
  readonly pairKey: string;
  readonly selectionKey: string;
  readonly windows: UsageComparisonWindowsResult;
  readonly currentEnvironments: readonly ComparisonEnvironmentInput[];
  readonly baselineEnvironments: readonly ComparisonEnvironmentInput[];
  readonly currentPending: boolean;
  readonly baselinePending: boolean;
  readonly fullYesterdayEnvironments?: readonly ComparisonEnvironmentInput[] | undefined;
  readonly fullYesterdayPending?: boolean | undefined;
  readonly lastSettled: SettledComparisonSnapshot | null;
}): {
  readonly nextSettled: SettledComparisonSnapshot | null;
  readonly display: ComparisonDisplayState;
} {
  const pairReady =
    !input.currentPending && !input.baselinePending && !(input.fullYesterdayPending ?? false);

  if (pairReady) {
    const evaluated = evaluateUsageComparison({
      windows: input.windows,
      environmentsA: input.currentEnvironments,
      environmentsB: input.baselineEnvironments,
    });
    const fullYesterdayMerged =
      input.fullYesterdayEnvironments !== undefined
        ? mergeUsage(
            input.fullYesterdayEnvironments
              .filter((env) => evaluated.intersection.comparableIdSet.has(env.environmentId))
              .flatMap((env) =>
                env.summary === null
                  ? []
                  : [{ environmentId: env.environmentId, label: env.label, summary: env.summary }],
              ),
            USAGE_CONTRACT_VERSION,
          )
        : null;
    const nextSettled: SettledComparisonSnapshot = {
      pairKey: input.pairKey,
      selectionKey: input.selectionKey,
      currentEnvironments: input.currentEnvironments,
      baselineEnvironments: input.baselineEnvironments,
      fullYesterdayEnvironments: input.fullYesterdayEnvironments,
      evaluated,
      fullYesterdayMerged,
    };
    return {
      nextSettled,
      display: {
        shown: evaluated,
        fullYesterdayMerged,
        showingKept: false,
        baselineLoading: false,
        currentOnlyMerged: null,
      },
    };
  }

  const keptValid =
    input.lastSettled !== null && input.lastSettled.selectionKey === input.selectionKey
      ? input.lastSettled
      : null;

  if (keptValid !== null) {
    return {
      nextSettled: keptValid,
      display: {
        shown: keptValid.evaluated,
        fullYesterdayMerged: keptValid.fullYesterdayMerged,
        showingKept: true,
        baselineLoading: input.baselinePending,
        currentOnlyMerged: null,
      },
    };
  }

  const currentOnlyMerged = !input.currentPending
    ? mergeUsage(
        input.currentEnvironments
          .filter((env) => env.isConnected && env.canReadDiagnostics && env.error === null)
          .flatMap((env) =>
            env.summary === null
              ? []
              : [{ environmentId: env.environmentId, label: env.label, summary: env.summary }],
          ),
        USAGE_CONTRACT_VERSION,
      )
    : null;

  return {
    nextSettled: null,
    display: {
      shown: null,
      fullYesterdayMerged: null,
      showingKept: false,
      baselineLoading: input.baselinePending,
      currentOnlyMerged,
    },
  };
}

export interface DriverEnvironmentPair {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
}

export function collectDriverEnvironmentPairs(
  presentations: LimitPresentations,
  pools: readonly {
    readonly driver: ProviderDriverKind;
    readonly windows: readonly LimitPoolWindow[];
  }[],
): readonly DriverEnvironmentPair[] {
  const seen = new Set<string>();
  const pairs: DriverEnvironmentPair[] = [];
  for (const pool of pools) {
    for (const window of pool.windows) {
      for (const member of window.columns) {
        if (!member.window) continue;
        for (const target of collectScopeTargetsForAccount(presentations, member.account)) {
          const key = `${target.environmentId}\0${pool.driver}`;
          if (seen.has(key)) continue;
          seen.add(key);
          pairs.push({ environmentId: target.environmentId, driver: pool.driver });
        }
      }
    }
  }
  return pairs;
}

export interface ResolvedPoolEfficiencyEntry {
  readonly key: string;
  readonly accountLabel: string;
  readonly showAccountLabel: boolean;
  readonly efficiency: QuotaTokenEfficiency;
  readonly comparison: QuotaTokenEfficiencyComparison | undefined;
}

export function resolvePoolWindowEfficiencies(input: {
  readonly presentations: LimitPresentations;
  readonly pool: LimitPoolWindow;
  readonly quotaHistoryByEnvironment: ReadonlyMap<
    EnvironmentId,
    { readonly history: UsageQuotaHistory | null }
  >;
  readonly formatAccountLabel: (account: LimitAccount) => string;
}): readonly ResolvedPoolEfficiencyEntry[] {
  const lookups: QuotaEfficiencyTargetLookup[] = [];
  const activeMembers = input.pool.columns.filter((member) => member.window !== null);
  for (const member of activeMembers) {
    const baseLabel = input.formatAccountLabel(member.account);
    const targets = collectScopeTargetsForAccount(input.presentations, member.account);
    const multiEnv = targets.length > 1;
    for (const target of targets) {
      const envLabel = input.presentations.get(target.environmentId)?.entry.target.label;
      const accountLabel =
        multiEnv && envLabel !== undefined ? `${baseLabel} (${envLabel})` : baseLabel;
      for (const scopeTargetKey of target.scopeTargetKeys) {
        lookups.push({
          environmentId: target.environmentId,
          scopeTargetKey,
          accountLabel,
          windowId: input.pool.id,
        });
      }
    }
  }
  const matched = selectWindowTokenEfficiencies(lookups, input.quotaHistoryByEnvironment);
  const showAccountLabel = activeMembers.length > 1 || matched.length > 1;
  return matched.map((item) => ({
    key: `${item.environmentId}:${item.scopeTargetKey}:${item.windowId}`,
    accountLabel: item.accountLabel,
    showAccountLabel,
    efficiency: item.entry.tokenEfficiency,
    comparison: item.entry.comparison,
  }));
}

export function resolveAccountWindowEfficiencies(input: {
  readonly presentations: LimitPresentations;
  readonly account: LimitAccount;
  readonly windowId: string;
  readonly quotaHistoryByEnvironment: ReadonlyMap<
    EnvironmentId,
    { readonly history: UsageQuotaHistory | null }
  >;
  readonly formatAccountLabel: (account: LimitAccount) => string;
}): readonly ResolvedPoolEfficiencyEntry[] {
  const baseLabel = input.formatAccountLabel(input.account);
  const targets = collectScopeTargetsForAccount(input.presentations, input.account);
  const multiEnv = targets.length > 1;
  const lookups: QuotaEfficiencyTargetLookup[] = [];
  for (const target of targets) {
    const envLabel = input.presentations.get(target.environmentId)?.entry.target.label;
    const accountLabel =
      multiEnv && envLabel !== undefined ? `${baseLabel} (${envLabel})` : baseLabel;
    for (const scopeTargetKey of target.scopeTargetKeys) {
      lookups.push({
        environmentId: target.environmentId,
        scopeTargetKey,
        accountLabel,
        windowId: input.windowId,
      });
    }
  }
  const matched = selectWindowTokenEfficiencies(lookups, input.quotaHistoryByEnvironment);
  return matched.map((item) => ({
    key: `${item.environmentId}:${item.scopeTargetKey}:${item.windowId}`,
    accountLabel: item.accountLabel,
    showAccountLabel: matched.length > 1,
    efficiency: item.entry.tokenEfficiency,
    comparison: item.entry.comparison,
  }));
}

interface ResolvedCycleEfficiencyPresentation {
  readonly efficiency: QuotaTokenEfficiency;
  readonly comparison: QuotaTokenEfficiencyComparison;
  readonly isOpenCycle: boolean;
  /** The open cycle shows the live window estimate, labelled "So far". */
  readonly isSoFar: boolean;
  /** Completeness badge, forced to `partial` whenever the estimate says history is incomplete. */
  readonly completeness: UsageQuotaCycle["completeness"];
}

function cycleEfficiencyContext(cycle: UsageQuotaCycle) {
  return {
    scopeTargetKey: cycle.scopeTargetKey,
    accountScopeKey: cycle.accountScopeKey,
    driver: cycle.driver,
    windowId: cycle.windowId,
  };
}

function isIncompleteHistory(efficiency: QuotaTokenEfficiency | undefined): boolean {
  return efficiency?.kind === "unavailable" && efficiency.reason === "incomplete_history";
}

function isIncompleteHistoryComparison(
  comparison: QuotaTokenEfficiencyComparison | undefined,
): boolean {
  return comparison?.kind === "not_comparable" && comparison.reason === "incomplete_history";
}

function findLiveWindowEfficiency(
  cycle: UsageQuotaCycle,
  liveWindowEfficiencies: readonly UsageQuotaWindowEfficiency[] | undefined,
): UsageQuotaWindowEfficiency | undefined {
  return liveWindowEfficiencies?.find(
    (entry) =>
      entry.scopeTargetKey === cycle.scopeTargetKey &&
      entry.windowId === cycle.windowId &&
      (entry.accountScopeKey === null || entry.accountScopeKey === cycle.accountScopeKey),
  );
}

/**
 * Resolves what a Cycle history row shows. The open cycle uses the live window estimate (the
 * same value as the window card), so "Incomplete cycle history" never blocks the live window; a
 * closed cycle keeps its own estimate. Each row is compared with the cycle before it of the same
 * scope and window only.
 */
export function resolveCycleEfficiencyPresentation(input: {
  readonly cycle: UsageQuotaCycle;
  readonly allCycles: readonly UsageQuotaCycle[];
  readonly index: number;
  readonly liveWindowEfficiencies?: readonly UsageQuotaWindowEfficiency[] | undefined;
}): ResolvedCycleEfficiencyPresentation {
  const { cycle, allCycles, index } = input;
  const isOpenCycle = cycle.closedAt === null;
  const liveMatch = isOpenCycle
    ? findLiveWindowEfficiency(cycle, input.liveWindowEfficiencies)
    : undefined;

  let efficiency: QuotaTokenEfficiency;
  if (isOpenCycle) {
    if (liveMatch !== undefined) {
      efficiency = liveMatch.tokenEfficiency;
    } else if (cycle.tokenEfficiency !== undefined && !isIncompleteHistory(cycle.tokenEfficiency)) {
      efficiency = cycle.tokenEfficiency;
    } else if (cycle.lastUsedPercent < 1) {
      efficiency = { kind: "unavailable", reason: "below_min_percent" };
    } else {
      efficiency = { kind: "unavailable", reason: "window_unknown" };
    }
  } else {
    efficiency = cycle.tokenEfficiency ?? {
      kind: "unavailable",
      reason: cycle.completeness === "partial" ? "incomplete_history" : "tokens_missing",
    };
  }

  let previous: UsageQuotaCycle | undefined;
  for (let i = index + 1; i < allCycles.length; i += 1) {
    const candidate = allCycles[i]!;
    if (
      candidate.scopeTargetKey === cycle.scopeTargetKey &&
      candidate.windowId === cycle.windowId
    ) {
      previous = candidate;
      break;
    }
  }

  let comparison: QuotaTokenEfficiencyComparison;
  if (isOpenCycle && liveMatch?.comparison !== undefined) {
    comparison = liveMatch.comparison;
  } else if (
    cycle.comparison !== undefined &&
    !(isOpenCycle && isIncompleteHistoryComparison(cycle.comparison))
  ) {
    comparison = cycle.comparison;
  } else {
    comparison = compareQuotaTokenEfficiency(
      efficiency,
      previous ? (previous.tokenEfficiency ?? null) : null,
      {
        partial: isOpenCycle,
        previousClosed: previous ? previous.closedAt !== null : undefined,
        previousCompleteness: previous?.completeness,
        currentContext: cycleEfficiencyContext(cycle),
        previousContext: previous ? cycleEfficiencyContext(previous) : undefined,
      },
    );
  }
  if (isOpenCycle && comparison.kind === "comparison" && !comparison.partial) {
    comparison = { ...comparison, partial: true };
  }

  return {
    efficiency,
    comparison,
    isOpenCycle,
    isSoFar: isOpenCycle && efficiency.kind === "estimate",
    completeness: isIncompleteHistory(efficiency) ? "partial" : cycle.completeness,
  };
}

export function resolveUsageSummaryTimeBounds(input: {
  readonly sinceDay: UsageDay;
  readonly untilDay: UsageDay;
  readonly timeZone: string;
  readonly sinceTime?: string | undefined;
  readonly untilTime?: string | undefined;
}): { readonly sinceTime: string; readonly untilTime: string } {
  return {
    sinceTime:
      input.sinceTime ?? new Date(localDayStartMs(input.sinceDay, input.timeZone)).toISOString(),
    untilTime:
      input.untilTime ?? new Date(localDayEndMs(input.untilDay, input.timeZone)).toISOString(),
  };
}

type ProviderEfficiencyPoolKind =
  | "gemini"
  | "thirdParty"
  | "cursorAuto"
  | "cursorApi"
  | "opencodeGo"
  | "claudeScoped"
  | "default";

export interface ProviderEfficiencyPoolGroup {
  readonly key: string;
  readonly environmentLabel: string | null;
  readonly poolKind: ProviderEfficiencyPoolKind;
  /** Model family suffix for `claudeScoped` pools, e.g. `OPUS`. */
  readonly poolSuffix: string | null;
  readonly entries: readonly UsageQuotaWindowEfficiency[];
}

function resolveProviderEfficiencyPool(entry: UsageQuotaWindowEfficiency): {
  readonly kind: ProviderEfficiencyPoolKind;
  readonly suffix: string | null;
} {
  if (entry.driver === "antigravity") {
    if (
      entry.windowId.startsWith("gemini-") ||
      entry.windowLabel.toLowerCase().startsWith("gemini")
    ) {
      return { kind: "gemini", suffix: null };
    }
    if (entry.windowId.startsWith("3p-") || /claude|gpt/i.test(entry.windowLabel)) {
      return { kind: "thirdParty", suffix: null };
    }
  }
  if (entry.driver === "cursor") {
    if (entry.windowId === "autoPercentUsed") return { kind: "cursorAuto", suffix: null };
    if (entry.windowId === "apiPercentUsed") return { kind: "cursorApi", suffix: null };
  }
  if (entry.driver === "opencode" && entry.windowId.startsWith("go_")) {
    return { kind: "opencodeGo", suffix: null };
  }
  if (entry.driver === "claudeAgent" && entry.windowId.startsWith("seven_day_")) {
    const suffix = entry.windowId.slice("seven_day_".length).toUpperCase();
    if (suffix.length > 0) return { kind: "claudeScoped", suffix };
  }
  return { kind: "default", suffix: null };
}

const WINDOW_KIND_RANK: Readonly<Record<UsageQuotaWindowEfficiency["windowKind"], number>> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

/**
 * Groups the live window estimates of one provider into lines for the Tokens view: one line per
 * environment, scope and quota pool, windows ordered shortest first.
 */
export function groupProviderWindowEfficiencies(
  provider: UsageProviderKind,
  quotaHistoryByEnvironment: ReadonlyMap<
    EnvironmentId,
    { readonly history: UsageQuotaHistory | null }
  >,
  environmentLabels?: ReadonlyMap<EnvironmentId, string>,
): readonly ProviderEfficiencyPoolGroup[] {
  const raw = selectProviderWindowEfficiencies(provider, quotaHistoryByEnvironment);
  if (raw.length === 0) return [];

  const distinctScopes = new Set(
    raw.map((item) => `${item.environmentId}\0${item.entry.scopeTargetKey}`),
  );
  const multiScope = distinctScopes.size > 1;
  const groups = new Map<
    string,
    {
      readonly environmentLabel: string | null;
      readonly poolKind: ProviderEfficiencyPoolKind;
      readonly poolSuffix: string | null;
      readonly entries: UsageQuotaWindowEfficiency[];
    }
  >();

  for (const item of raw) {
    const pool = resolveProviderEfficiencyPool(item.entry);
    const key = `${item.environmentId}\0${item.entry.scopeTargetKey}\0${pool.kind}\0${pool.suffix ?? ""}`;
    const existing = groups.get(key);
    if (existing) {
      existing.entries.push(item.entry);
    } else {
      groups.set(key, {
        environmentLabel: multiScope ? (environmentLabels?.get(item.environmentId) ?? null) : null,
        poolKind: pool.kind,
        poolSuffix: pool.suffix,
        entries: [item.entry],
      });
    }
  }

  const ordered: ProviderEfficiencyPoolGroup[] = [];
  for (const [key, group] of groups) {
    ordered.push({
      key,
      environmentLabel: group.environmentLabel,
      poolKind: group.poolKind,
      poolSuffix: group.poolSuffix,
      entries: [...group.entries].sort(
        (a, b) =>
          WINDOW_KIND_RANK[a.windowKind] - WINDOW_KIND_RANK[b.windowKind] ||
          (a.windowDurationMins ?? Number.MAX_SAFE_INTEGER) -
            (b.windowDurationMins ?? Number.MAX_SAFE_INTEGER),
      ),
    });
  }
  return ordered;
}

interface ResolvedModelEfficiencyForTokensView {
  /** Per-model estimate of the primary (shortest) window, or the reason it is unavailable. */
  readonly efficiency: QuotaModelTokenEfficiency;
  readonly primary: QuotaModelWindowEfficiency | null;
  readonly otherWindows: readonly QuotaModelWindowEfficiency[];
  /** Baseline period estimate; null when Compare is off. */
  readonly baselineEfficiency: QuotaModelTokenEfficiency | null;
  /** Comparison against the baseline period; null when Compare is off. */
  readonly comparison: QuotaTokenEfficiencyComparison | null;
}

type QuotaHistoryByEnvironment = ReadonlyMap<
  EnvironmentId,
  { readonly history: UsageQuotaHistory | null }
>;

function pickModelMatch(
  matches: readonly ResolvedQuotaModelEfficiency[],
): ResolvedQuotaModelEfficiency | null {
  if (matches.length === 0) return null;
  return (
    matches.find((item) => item.entry.primary.tokenEfficiency.kind === "estimate") ?? matches[0]!
  );
}

function missingModelEfficiency(
  provider: UsageProviderKind,
  historyByEnvironment: QuotaHistoryByEnvironment,
): QuotaModelTokenEfficiency {
  return {
    kind: "unavailable",
    reason:
      selectProviderWindowEfficiencies(provider, historyByEnvironment).length === 0
        ? "no_quota_pool"
        : "not_enough_history",
  };
}

function modelWindowContext(entry: QuotaModelWindowEfficiency) {
  return {
    scopeTargetKey: entry.scopeTargetKey,
    accountScopeKey: entry.accountScopeKey,
    driver: entry.driver,
    windowId: entry.windowId,
  };
}

/**
 * Resolves the per-model tokens/1% value for the Tokens view. The value comes only from the
 * server's pure-interval attribution; a pool percentage is never split across models. With a
 * baseline, compares the same environment, scope and window only.
 */
export function resolveModelEfficiencyForTokensView(input: {
  readonly provider: UsageProviderKind;
  readonly model: string;
  readonly currentHistoryByEnvironment: QuotaHistoryByEnvironment;
  readonly baselineHistoryByEnvironment?: QuotaHistoryByEnvironment | undefined;
}): ResolvedModelEfficiencyForTokensView {
  const currentMatch = pickModelMatch(
    selectModelTokenEfficiency(input.provider, input.model, input.currentHistoryByEnvironment),
  );
  const primary = currentMatch?.entry.primary ?? null;
  const efficiency =
    primary?.tokenEfficiency ??
    missingModelEfficiency(input.provider, input.currentHistoryByEnvironment);
  const otherWindows = currentMatch?.entry.otherWindows ?? [];

  if (input.baselineHistoryByEnvironment === undefined) {
    return { efficiency, primary, otherWindows, baselineEfficiency: null, comparison: null };
  }

  const baselineMatch =
    currentMatch === null || primary === null
      ? null
      : (selectModelTokenEfficiency(
          input.provider,
          input.model,
          input.baselineHistoryByEnvironment,
        ).find(
          (item) =>
            item.environmentId === currentMatch.environmentId &&
            item.entry.primary.scopeTargetKey === primary.scopeTargetKey &&
            item.entry.primary.windowId === primary.windowId,
        ) ?? null);
  const baselinePrimary = baselineMatch?.entry.primary ?? null;
  const baselineEfficiency =
    baselinePrimary?.tokenEfficiency ??
    missingModelEfficiency(input.provider, input.baselineHistoryByEnvironment);

  const comparison = compareQuotaTokenEfficiency(efficiency, baselineEfficiency, {
    partial: false,
    ...(primary !== null ? { currentContext: modelWindowContext(primary) } : {}),
    ...(baselinePrimary !== null ? { previousContext: modelWindowContext(baselinePrimary) } : {}),
  });

  return { efficiency, primary, otherWindows, baselineEfficiency, comparison };
}
