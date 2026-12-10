import {
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type EnvironmentId,
  type ProviderDriverKind,
  type QuotaTokenEfficiency,
  type UsageProviderKind,
  type UsageQuotaCycle,
  type UsageQuotaHistory,
  type UsageSummary,
} from "@t3tools/contracts";
import {
  buildUsageComparisonSummary,
  computeComparisonWindows,
  computeMetricDelta,
  formatUsageDayInTimeZone,
  intersectHealthyEnvironments,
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
  selectWindowTokenEfficiencies,
  type QuotaEfficiencyTargetLookup,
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
  }));
}

export function resolveCompletedCycleEfficiency(
  cycle: UsageQuotaCycle,
): QuotaTokenEfficiency | null {
  if (cycle.closedAt === null) return null;
  if (cycle.tokenEfficiency !== undefined) return cycle.tokenEfficiency;
  return {
    kind: "unavailable",
    reason: cycle.completeness === "partial" ? "incomplete_history" : "tokens_missing",
  };
}
