import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type UsageQuotaCycle,
  type UsageQuotaHistory,
  type UsageQuotaWindowEfficiency,
  type UsageSummary,
} from "@t3tools/contracts";
import { computeComparisonWindows } from "@t3tools/shared/usageCompare";
import type {
  LimitAccount,
  LimitPoolWindow,
  LimitPresentations,
} from "@t3tools/shared/usageLimits";
import {
  formatQuotaModelTokenEfficiencyDisplay,
  formatQuotaTokenEfficiencyComparisonDisplay,
  formatQuotaTokenEfficiencyDisplay,
} from "@t3tools/shared/usageLimitsCopy";
import { describe, expect, it } from "vite-plus/test";

import {
  buildComparisonPairKey,
  buildComparisonSelectionKey,
  buildCompareTotalsCells,
  buildPairedChartSeries,
  collectDriverEnvironmentPairs,
  computeCycleUsedDelta,
  evaluateUsageComparison,
  filterAndSortQuotaCycles,
  formatDeltaValueSummary,
  groupProviderWindowEfficiencies,
  resolveAccountWindowEfficiencies,
  resolveCycleEfficiencyPresentation,
  resolveModelEfficiencyForTokensView,
  resolvePoolWindowEfficiencies,
  resolveUsageSummaryTimeBounds,
  selectShownComparison,
  type ComparisonEnvironmentInput,
} from "./usageCompareState.ts";

function makeSummary(input: {
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly uncachedInputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly outputTokens?: number;
  readonly unpricedRecords?: number;
  readonly records?: number;
}): UsageSummary {
  const cached = input.cachedInputTokens ?? 0;
  const uncached = input.uncachedInputTokens ?? 0;
  const output = input.outputTokens ?? Math.max(0, input.totalTokens - cached - uncached);
  const records = input.records ?? 10;
  const unpricedRecords = input.unpricedRecords ?? 0;
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-12-08T12:00:00.000Z",
    sinceDay: UsageDay.make("2026-12-01"),
    untilDay: UsageDay.make("2026-12-08"),
    timeZone: "UTC",
    buckets: [
      {
        day: UsageDay.make("2026-12-08"),
        provider: "claude",
        model: "claude-sonnet-4-5",
        records,
        sessions: 2,
        unpricedRecords,
        unpricedTokens: unpricedRecords >= records ? input.totalTokens : 0,
        costUsd: input.costUsd,
        costSource: unpricedRecords >= records ? "unpriced" : "modelPriced",
        cacheSavingsUsd: unpricedRecords >= records ? 0 : 2.5,
        totals: {
          uncachedInputTokens: uncached,
          cachedInputTokens: cached,
          cacheCreationTokens: 0,
          outputTokens: output,
          reasoningTokens: 0,
        },
      },
    ],
    sources: [
      {
        fingerprint: {
          hostId: "host-1",
          provider: "claude",
          resolvedHomePath: "/home/.claude",
          volumeId: "vol-1",
        },
        status: "ok",
        scannedFiles: 1,
        skippedFiles: 0,
        distinctSessions: 2,
        malformedRecords: 0,
        message: null,
      },
    ],
    pricing: { status: "fresh", source: "bundled", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 5,
  };
}

function makeEnv(
  id: string,
  summary: UsageSummary | null,
  overrides: Partial<ComparisonEnvironmentInput> = {},
): ComparisonEnvironmentInput {
  return {
    environmentId: EnvironmentId.make(id),
    label: `Env ${id}`,
    isConnected: true,
    canReadDiagnostics: true,
    isPending: false,
    error: null,
    summary,
    ...overrides,
  };
}

function makeCycle(overrides: Partial<UsageQuotaCycle> = {}): UsageQuotaCycle {
  return {
    id: 1,
    sourceKind: "provider",
    scopeTargetKey: "provider:claude-main",
    driver: ProviderDriverKind.make("claudeAgent"),
    accountScopeKey: "epoch-a",
    windowId: "five_hour",
    windowKind: "session",
    windowLabel: "5h",
    windowDurationMins: 300,
    startedAt: "2026-12-08T00:00:00.000Z",
    closedAt: "2026-12-08T05:00:00.000Z",
    resetsAt: "2026-12-08T05:00:00.000Z",
    lastObservedAt: "2026-12-08T04:55:00.000Z",
    msBeforeReset: 5 * 60_000,
    observationBadgeKind: "atReset",
    observationLabel: "At reset",
    lastUsedPercent: 42,
    peakUsedPercent: 45,
    sampleCount: 12,
    completeness: "complete",
    capacityStatus: "unavailable",
    ...overrides,
  };
}

describe("nitro usageCompareState", () => {
  it("intersects healthy environments across both windows and surfaces excluded labels", () => {
    const windows = computeComparisonWindows(
      { preset: "7d" },
      Date.parse("2026-12-08T12:00:00.000Z"),
      "UTC",
    );
    const result = evaluateUsageComparison({
      windows,
      environmentsA: [
        makeEnv("env-1", makeSummary({ costUsd: 12, totalTokens: 1200 })),
        makeEnv("env-2", makeSummary({ costUsd: 99, totalTokens: 9900 })),
      ],
      environmentsB: [
        makeEnv("env-1", makeSummary({ costUsd: 6, totalTokens: 600 })),
        makeEnv("env-2", null, { isConnected: false, error: "Offline" }),
      ],
    });

    expect(result.comparableCount).toBe(1);
    expect(result.excludedLabels).toEqual(["Env env-2"]);
    expect(result.comparison.costUsd.current).toBe(12);
    expect(result.comparison.costUsd.baseline).toBe(6);
    expect(result.comparison.costUsd.pct).toBeCloseTo(100);
  });

  it("holds lastSettled while baseline loads within the same selection", () => {
    const windows = computeComparisonWindows(
      { preset: "7d" },
      Date.parse("2026-12-08T12:00:00.000Z"),
      "UTC",
    );
    const selectionKey = buildComparisonSelectionKey(null);
    const envA = [makeEnv("env-1", makeSummary({ costUsd: 20, totalTokens: 2000 }))];
    const envB = [makeEnv("env-1", makeSummary({ costUsd: 10, totalTokens: 1000 }))];

    const first = selectShownComparison({
      pairKey: buildComparisonPairKey(windows, selectionKey),
      selectionKey,
      windows,
      currentEnvironments: envA,
      baselineEnvironments: envB,
      currentPending: false,
      baselinePending: false,
      lastSettled: null,
    });
    expect(first.nextSettled).not.toBeNull();

    const nextWindows = computeComparisonWindows(
      { preset: "30d" },
      Date.parse("2026-12-08T12:00:00.000Z"),
      "UTC",
    );
    const pending = selectShownComparison({
      pairKey: buildComparisonPairKey(nextWindows, selectionKey),
      selectionKey,
      windows: nextWindows,
      currentEnvironments: [makeEnv("env-1", null, { isPending: true })],
      baselineEnvironments: [makeEnv("env-1", null, { isPending: true })],
      currentPending: true,
      baselinePending: true,
      lastSettled: first.nextSettled,
    });
    expect(pending.display.showingKept).toBe(true);
    expect(pending.display.baselineLoading).toBe(true);
    expect(pending.display.shown?.comparison.costUsd.current).toBe(20);
  });

  it("computes paired chart peak = max(peakA, peakB) across windows", () => {
    const series = buildPairedChartSeries({
      daysA: ["2026-12-07", "2026-12-08"],
      dailyA: [
        {
          day: UsageDay.make("2026-12-07"),
          costUsd: 4,
          totalTokens: 400,
          byProvider: new Map([["claude", { costUsd: 4, totalTokens: 400 }]]),
        },
        {
          day: UsageDay.make("2026-12-08"),
          costUsd: 5,
          totalTokens: 500,
          byProvider: new Map([["claude", { costUsd: 5, totalTokens: 500 }]]),
        },
      ],
      daysB: ["2026-12-05", "2026-12-06"],
      dailyB: [
        {
          day: UsageDay.make("2026-12-05"),
          costUsd: 18,
          totalTokens: 1800,
          byProvider: new Map([["claude", { costUsd: 18, totalTokens: 1800 }]]),
        },
      ],
      metric: "cost",
    });

    expect(series.peak).toBe(18);
    expect(series.buckets[0]?.baseline?.total).toBe(18);
  });

  it("injects Cache hit cell with pp delta and retains all 6 existing Totals cells", () => {
    const windows = computeComparisonWindows(
      { preset: "7d" },
      Date.parse("2026-12-08T12:00:00.000Z"),
      "UTC",
    );
    const evaluated = evaluateUsageComparison({
      windows,
      environmentsA: [
        makeEnv(
          "env-1",
          makeSummary({
            costUsd: 10,
            totalTokens: 1000,
            cachedInputTokens: 600,
            uncachedInputTokens: 400,
          }),
        ),
      ],
      environmentsB: [
        makeEnv(
          "env-1",
          makeSummary({
            costUsd: 8,
            totalTokens: 800,
            cachedInputTokens: 400,
            uncachedInputTokens: 400,
          }),
        ),
      ],
    });
    const cells = buildCompareTotalsCells({
      merged: evaluated.currentMerged,
      baselineMerged: evaluated.baselineMerged,
      comparison: evaluated.comparison,
      isPast24Hours: false,
      locale: "en-US",
      unavailableLabel: "Unavailable",
      unpricedLabel: "Unpriced",
      labels: {
        processedTokens: "Processed tokens",
        cacheSavings: "Cache savings",
        cacheHit: "Cache hit",
        cachedInput: "Cached input",
        uncachedInput: "Uncached input",
        output: "Output",
        unpriced: "Unpriced",
        perActiveHour: (t) => `${t} per active hour`,
        perActiveDay: (t) => `${t} per active day`,
        ratioRawCost: (r) => `${r}x`,
        vsFullRates: "vs full input rates",
        ofObservedInput: (s) => `${s} of observed input`,
        cacheWrites: (t) => `${t} cache writes`,
        inclReasoning: (t) => `incl. ${t}`,
        excludedFromCost: "excluded",
        ofTotalInput: "of total input",
        vsBaseline: (v) => `vs ${v}`,
      },
    });

    expect(cells.map((cell) => cell.id)).toEqual([
      "processedTokens",
      "cacheSavings",
      "cacheHit",
      "cachedInput",
      "uncachedInput",
      "output",
      "unpriced",
    ]);
    const cacheHitCell = cells.find((cell) => cell.id === "cacheHit");
    expect(cacheHitCell?.delta?.pp).toBeCloseTo(10);
    expect(
      formatDeltaValueSummary(cacheHitCell!.delta!, "en-US", {
        newLabel: "New",
        unavailableLabel: "Unavailable",
        unpricedLabel: "Unpriced",
        perDaySuffix: (v) => `${v}/d`,
      }),
    ).toBe("+10 pp");
  });

  it("renders Unpriced instead of $0.00 for cacheSavings when records are unpriced", () => {
    const windows = computeComparisonWindows(
      { preset: "7d" },
      Date.parse("2026-12-08T12:00:00.000Z"),
      "UTC",
    );
    const evaluated = evaluateUsageComparison({
      windows,
      environmentsA: [
        makeEnv(
          "env-1",
          makeSummary({ costUsd: 0, totalTokens: 500, records: 3, unpricedRecords: 3 }),
        ),
      ],
      environmentsB: [
        makeEnv(
          "env-1",
          makeSummary({ costUsd: 0, totalTokens: 400, records: 2, unpricedRecords: 2 }),
        ),
      ],
    });
    expect(evaluated.comparison.cacheSavingsUsd.state).toBe("unpriced");
    const cells = buildCompareTotalsCells({
      merged: evaluated.currentMerged,
      baselineMerged: evaluated.baselineMerged,
      comparison: evaluated.comparison,
      isPast24Hours: false,
      locale: "en-US",
      unavailableLabel: "Unavailable",
      unpricedLabel: "Unpriced",
      labels: {
        processedTokens: "Processed tokens",
        cacheSavings: "Cache savings",
        cacheHit: "Cache hit",
        cachedInput: "Cached input",
        uncachedInput: "Uncached input",
        output: "Output",
        unpriced: "Unpriced",
        perActiveHour: (t) => `${t} per active hour`,
        perActiveDay: (t) => `${t} per active day`,
        ratioRawCost: (r) => `${r}x`,
        vsFullRates: "vs full input rates",
        ofObservedInput: (s) => `${s} of observed input`,
        cacheWrites: (t) => `${t} cache writes`,
        inclReasoning: (t) => `incl. ${t}`,
        excludedFromCost: "excluded",
        ofTotalInput: "of total input",
        vsBaseline: (v) => `vs ${v}`,
      },
    });
    const savingsCell = cells.find((cell) => cell.id === "cacheSavings");
    expect(savingsCell?.value).toBe("Unpriced");
    expect(savingsCell?.baselineValue).toBe("vs Unpriced");
  });

  it("computes cycle pp deltas within same epoch and skips across epochs", () => {
    const cycles = filterAndSortQuotaCycles(
      [
        makeCycle({
          id: 3,
          accountScopeKey: "epoch-b",
          startedAt: "2026-12-08T10:00:00.000Z",
          lastUsedPercent: 30,
        }),
        makeCycle({
          id: 2,
          accountScopeKey: "epoch-a",
          startedAt: "2026-12-08T05:00:00.000Z",
          lastUsedPercent: 60,
        }),
        makeCycle({
          id: 1,
          accountScopeKey: "epoch-a",
          startedAt: "2026-12-08T00:00:00.000Z",
          lastUsedPercent: 45,
        }),
      ],
      "five_hour",
      "session",
      new Set(["provider:claude-main"]),
    );

    expect(computeCycleUsedDelta(cycles, 0)).toBeNull();
    expect(computeCycleUsedDelta(cycles, 1)?.pp).toBeCloseTo(15);
  });

  it("collects unique driver-environment pairs and isolates multi-account efficiencies", () => {
    const env1 = EnvironmentId.make("env-1");
    const instA = ProviderInstanceId.make("claude-a");
    const instB = ProviderInstanceId.make("claude-b");
    const limitsA = {
      checkedAt: "2026-12-08T10:00:00Z",
      windows: [
        {
          id: "seven_day",
          kind: "weekly" as const,
          label: "Weekly",
          usedPercent: 40,
          resetsAt: "2026-12-15T00:00:00Z",
        },
      ],
    };
    const limitsB = {
      checkedAt: "2026-12-08T10:00:00Z",
      windows: [
        {
          id: "seven_day",
          kind: "weekly" as const,
          label: "Weekly",
          usedPercent: 0.4,
          resetsAt: "2026-12-15T00:00:00Z",
        },
      ],
    };

    const presentations: LimitPresentations = new Map([
      [
        env1,
        {
          entry: { target: { label: "Local" } },
          serverConfig: {
            providers: [
              {
                driver: ProviderDriverKind.make("claudeAgent"),
                instanceId: instA,
                displayName: "Work Claude",
                enabled: true,
                installed: true,
                version: "1.0.0",
                status: "ready",
                auth: { status: "authenticated", type: "oauth", label: "Max" },
                checkedAt: "2026-12-08T10:00:00Z",
                slashCommands: [],
                skills: [],
                models: [],
                usageLimits: limitsA,
              },
              {
                driver: ProviderDriverKind.make("claudeAgent"),
                instanceId: instB,
                displayName: "Personal Claude",
                enabled: true,
                installed: true,
                version: "1.0.0",
                status: "ready",
                auth: { status: "authenticated", type: "oauth", label: "Pro" },
                checkedAt: "2026-12-08T10:00:00Z",
                slashCommands: [],
                skills: [],
                models: [],
                usageLimits: limitsB,
              },
            ],
            usageLimitSources: [],
          },
        },
      ],
    ]);

    const accountA: LimitAccount = {
      key: `${env1}:${instA}`,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Work Claude",
      email: "work@example.com",
      plan: "Max",
      accentColor: undefined,
      environments: [{ environmentId: env1, label: "Local" }],
      sourceLabel: null,
      redeem: { environmentId: env1, input: { instanceId: instA } },
      limits: limitsA,
    };
    const accountB: LimitAccount = {
      key: `${env1}:${instB}`,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Personal Claude",
      email: "me@example.com",
      plan: "Pro",
      accentColor: undefined,
      environments: [{ environmentId: env1, label: "Local" }],
      sourceLabel: null,
      redeem: { environmentId: env1, input: { instanceId: instB } },
      limits: limitsB,
    };

    const poolWindow: LimitPoolWindow = {
      id: "seven_day",
      kind: "weekly",
      label: "Weekly",
      remainingPercent: 60,
      usedPercent: 40,
      pace: "on",
      paceRemainingPercent: 60,
      columns: [
        { account: accountA, window: limitsA.windows[0]!, refillPercent: 0 },
        { account: accountB, window: limitsB.windows[0]!, refillPercent: 0 },
      ],
      members: [
        { account: accountA, window: limitsA.windows[0]!, refillPercent: 0 },
        { account: accountB, window: limitsB.windows[0]!, refillPercent: 0 },
      ],
      resets: [],
    };

    expect(
      collectDriverEnvironmentPairs(presentations, [
        { driver: ProviderDriverKind.make("claudeAgent"), windows: [poolWindow] },
      ]),
    ).toEqual([{ environmentId: env1, driver: ProviderDriverKind.make("claudeAgent") }]);

    const historyEnv1: UsageQuotaHistory = {
      trackingSince: "2026-12-01T00:00:00Z",
      capacityStatus: "unavailable",
      generatedAt: "2026-12-08T10:00:00Z",
      scopes: [],
      cycles: [],
      snapshots: [],
      windowEfficiencies: [
        {
          sourceKind: "provider",
          scopeTargetKey: `provider:${instA}`,
          accountScopeKey: "epoch-a",
          driver: ProviderDriverKind.make("claudeAgent"),
          windowId: "seven_day",
          windowKind: "weekly",
          windowLabel: "Weekly",
          resetsAt: "2026-12-15T00:00:00Z",
          windowDurationMins: 10_080,
          usedPercent: 40,
          tokenEfficiency: {
            kind: "estimate",
            tokensPerPercent: 42_500,
            tokens: 1_700_000,
            percentUsed: 40,
            windowStart: "2026-12-08T00:00:00Z",
            windowEnd: "2026-12-08T10:00:00Z",
          },
        },
        {
          sourceKind: "provider",
          scopeTargetKey: `provider:${instB}`,
          accountScopeKey: "epoch-b",
          driver: ProviderDriverKind.make("claudeAgent"),
          windowId: "seven_day",
          windowKind: "weekly",
          windowLabel: "Weekly",
          resetsAt: "2026-12-15T00:00:00Z",
          windowDurationMins: 10_080,
          usedPercent: 0.4,
          tokenEfficiency: {
            kind: "unavailable",
            reason: "below_min_percent",
          },
        },
      ],
    };

    const quotaHistoryByEnvironment = new Map([[env1, { history: historyEnv1 }]]);
    const poolEntries = resolvePoolWindowEfficiencies({
      presentations,
      pool: poolWindow,
      quotaHistoryByEnvironment,
      formatAccountLabel: (acc) => acc.displayName ?? acc.driver,
    });
    expect(poolEntries).toHaveLength(2);
    expect(formatQuotaTokenEfficiencyDisplay(poolEntries[0]!.efficiency, "en-US")).toMatchObject({
      kind: "estimate",
      label: "Estimated",
      valueText: "~42.5K tokens / 1%",
      text: "Estimated: ~42.5K tokens / 1%",
    });
    expect(formatQuotaTokenEfficiencyDisplay(poolEntries[1]!.efficiency, "en-US")).toMatchObject({
      kind: "unavailable",
      label: "Unavailable",
      reasonText: "Less than 1% used (too noisy)",
    });

    const accountEntries = resolveAccountWindowEfficiencies({
      presentations,
      account: accountA,
      windowId: "seven_day",
      quotaHistoryByEnvironment,
      formatAccountLabel: (acc) => acc.displayName ?? acc.driver,
    });
    expect(accountEntries).toHaveLength(1);
    expect(accountEntries[0]?.efficiency.kind).toBe("estimate");
  });

  it("resolves open and closed cycle presentations with partial comparisons and badge agreement", () => {
    const previousCompleted: UsageQuotaCycle = {
      id: 1,
      sourceKind: "provider",
      driver: ProviderDriverKind.make("antigravity"),
      accountScopeKey: "epoch-a",
      scopeTargetKey: "provider:ag-main",
      windowId: "gemini-5h",
      windowKind: "session",
      windowLabel: "Gemini 5-hour",
      windowDurationMins: 300,
      startedAt: "2026-12-08T00:00:00.000Z",
      resetsAt: "2026-12-08T05:00:00.000Z",
      closedAt: "2026-12-08T05:00:00.000Z",
      lastObservedAt: "2026-12-08T04:55:00.000Z",
      lastUsedPercent: 30,
      peakUsedPercent: 30,
      sampleCount: 4,
      completeness: "complete",
      msBeforeReset: 300_000,
      observationBadgeKind: "atReset",
      observationLabel: "At reset",
      capacityStatus: "unavailable",
      tokenEfficiency: {
        kind: "estimate",
        tokensPerPercent: 1_800_000,
        tokens: 54_000_000,
        percentUsed: 30,
        windowStart: "2026-12-08T00:00:00.000Z",
        windowEnd: "2026-12-08T05:00:00.000Z",
      },
    };
    const openCycle: UsageQuotaCycle = {
      ...previousCompleted,
      id: 2,
      startedAt: "2026-12-08T05:00:00.000Z",
      resetsAt: "2026-12-08T10:00:00.000Z",
      closedAt: null,
      lastObservedAt: "2026-12-08T07:00:00.000Z",
      lastUsedPercent: 20,
      peakUsedPercent: 20,
      tokenEfficiency: { kind: "unavailable", reason: "incomplete_history" },
    };
    const liveWindow: UsageQuotaWindowEfficiency = {
      sourceKind: "provider",
      scopeTargetKey: "provider:ag-main",
      accountScopeKey: "epoch-a",
      driver: ProviderDriverKind.make("antigravity"),
      windowId: "gemini-5h",
      windowKind: "session",
      windowLabel: "Gemini 5-hour",
      resetsAt: "2026-12-08T10:00:00.000Z",
      windowDurationMins: 300,
      usedPercent: 20,
      tokenEfficiency: {
        kind: "estimate",
        tokensPerPercent: 2_100_000,
        tokens: 42_000_000,
        percentUsed: 20,
        windowStart: "2026-12-08T05:00:00.000Z",
        windowEnd: "2026-12-08T10:00:00.000Z",
      },
    };

    const cycles = [openCycle, previousCompleted];
    const openPresentation = resolveCycleEfficiencyPresentation({
      cycle: openCycle,
      allCycles: cycles,
      index: 0,
      liveWindowEfficiencies: [liveWindow],
    });
    expect(openPresentation.isOpenCycle).toBe(true);
    expect(openPresentation.isSoFar).toBe(true);
    expect(openPresentation.efficiency).toEqual(liveWindow.tokenEfficiency);
    expect(openPresentation.comparison).toMatchObject({
      kind: "comparison",
      direction: "up",
      absoluteChange: 300_000,
      partial: true,
    });
    expect(
      formatQuotaTokenEfficiencyComparisonDisplay(openPresentation.comparison, "en"),
    ).toMatchObject({
      kind: "comparison",
      deltaText: "+0.3M tokens / 1%",
      scopeLabel: "So far vs previous full cycle",
    });

    const contradictoryClosed: UsageQuotaCycle = {
      ...previousCompleted,
      id: 3,
      completeness: "complete",
      tokenEfficiency: { kind: "unavailable", reason: "incomplete_history" },
    };
    expect(
      resolveCycleEfficiencyPresentation({
        cycle: contradictoryClosed,
        allCycles: [contradictoryClosed],
        index: 0,
      }).completeness,
    ).toBe("partial");
  });

  it("groups provider window efficiencies by pool and resolves per-model tokens/1% with compare", () => {
    const env1 = EnvironmentId.make("env-1");
    const makeWindow = (
      windowId: string,
      windowKind: "session" | "weekly",
      windowLabel: string,
      durationMins: number,
      tpp: number,
    ): UsageQuotaWindowEfficiency => ({
      sourceKind: "provider",
      scopeTargetKey: "provider:ag-1",
      accountScopeKey: "epoch-1",
      driver: ProviderDriverKind.make("antigravity"),
      windowId,
      windowKind,
      windowLabel,
      resetsAt: "2026-12-09T15:00:00Z",
      windowDurationMins: durationMins,
      usedPercent: 10,
      tokenEfficiency: {
        kind: "estimate",
        tokensPerPercent: tpp,
        tokens: tpp * 10,
        percentUsed: 10,
        windowStart: "2026-12-09T10:00:00Z",
        windowEnd: "2026-12-09T15:00:00Z",
      },
    });

    const currentHistory: UsageQuotaHistory = {
      trackingSince: "2026-12-01T00:00:00Z",
      capacityStatus: "unavailable",
      generatedAt: "2026-12-09T12:00:00Z",
      scopes: [],
      cycles: [],
      snapshots: [],
      windowEfficiencies: [
        makeWindow("gemini-weekly", "weekly", "Gemini Weekly", 10_080, 22_900_000),
        makeWindow("gemini-5h", "session", "Gemini 5-hour", 300, 1_800_000),
        makeWindow("3p-5h", "session", "Claude / GPT 5-hour", 300, 1_200_000),
      ],
      modelEfficiencies: [
        {
          provider: "antigravity",
          model: "gemini-3-pro",
          primary: {
            scopeTargetKey: "provider:ag-1",
            accountScopeKey: "epoch-1",
            driver: ProviderDriverKind.make("antigravity"),
            windowId: "gemini-5h",
            windowKind: "session",
            windowLabel: "Gemini 5-hour",
            windowDurationMins: 300,
            tokenEfficiency: {
              kind: "estimate",
              tokensPerPercent: 1_800_000,
              tokens: 18_000_000,
              percentUsed: 10,
              pureIntervals: 4,
              totalIntervals: 4,
            },
          },
          otherWindows: [],
        },
        {
          provider: "antigravity",
          model: "claude-sonnet-4",
          primary: {
            scopeTargetKey: "provider:ag-1",
            accountScopeKey: "epoch-1",
            driver: ProviderDriverKind.make("antigravity"),
            windowId: "3p-5h",
            windowKind: "session",
            windowLabel: "Claude / GPT 5-hour",
            windowDurationMins: 300,
            tokenEfficiency: { kind: "unavailable", reason: "mixed_usage" },
          },
          otherWindows: [],
        },
      ],
    };

    const baselineHistory: UsageQuotaHistory = {
      ...currentHistory,
      modelEfficiencies: [
        {
          provider: "antigravity",
          model: "gemini-3-pro",
          primary: {
            scopeTargetKey: "provider:ag-1",
            accountScopeKey: "epoch-1",
            driver: ProviderDriverKind.make("antigravity"),
            windowId: "gemini-5h",
            windowKind: "session",
            windowLabel: "Gemini 5-hour",
            windowDurationMins: 300,
            tokenEfficiency: {
              kind: "estimate",
              tokensPerPercent: 1_500_000,
              tokens: 15_000_000,
              percentUsed: 10,
              pureIntervals: 3,
              totalIntervals: 3,
            },
          },
          otherWindows: [],
        },
      ],
    };

    const currentMap = new Map([[env1, { history: currentHistory }]]);
    const baselineMap = new Map([[env1, { history: baselineHistory }]]);

    const groups = groupProviderWindowEfficiencies("antigravity", currentMap);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.poolKind).toBe("gemini");
    expect(groups[0]?.entries.map((entry) => entry.windowId)).toEqual([
      "gemini-5h",
      "gemini-weekly",
    ]);
    expect(groups[1]?.poolKind).toBe("thirdParty");

    const pureModel = resolveModelEfficiencyForTokensView({
      provider: "antigravity",
      model: "gemini-3-pro",
      currentHistoryByEnvironment: currentMap,
      baselineHistoryByEnvironment: baselineMap,
    });
    expect(formatQuotaModelTokenEfficiencyDisplay(pureModel.efficiency, "en")).toMatchObject({
      kind: "estimate",
      valueText: "~1.8M tokens / 1%",
    });
    expect(pureModel.comparison).toMatchObject({
      kind: "comparison",
      direction: "up",
      absoluteChange: 300_000,
      partial: false,
    });

    expect(
      resolveModelEfficiencyForTokensView({
        provider: "antigravity",
        model: "claude-sonnet-4",
        currentHistoryByEnvironment: currentMap,
      }).efficiency,
    ).toEqual({ kind: "unavailable", reason: "mixed_usage" });

    expect(
      resolveModelEfficiencyForTokensView({
        provider: "grok",
        model: "grok-4",
        currentHistoryByEnvironment: currentMap,
      }).efficiency,
    ).toEqual({ kind: "unavailable", reason: "no_quota_pool" });

    const bounds = resolveUsageSummaryTimeBounds({
      sinceDay: UsageDay.make("2026-12-01"),
      untilDay: UsageDay.make("2026-12-09"),
      timeZone: "UTC",
    });
    expect(bounds.sinceTime).toBe("2026-12-01T00:00:00.000Z");
    expect(bounds.untilTime).toBe("2026-12-10T00:00:00.000Z");
  });
});

describe("quota efficiency display preferences", () => {
  const efficiency = {
    kind: "estimate" as const,
    tokensPerPercent: 1_500_000,
    tokens: 3_000_000,
    percentUsed: 2,
    windowStart: "2026-12-01T00:00:00.000Z",
    windowEnd: "2026-12-02T00:00:00.000Z",
    costUsd: 2,
    costUsdPerPercent: 0.5,
  };

  it("restates the same estimate 100x larger from / 1% to / 100%", () => {
    const perOne = formatQuotaTokenEfficiencyDisplay(efficiency, "en", undefined, {
      scale: "per_1_percent",
    });
    const perHundred = formatQuotaTokenEfficiencyDisplay(efficiency, "en", undefined, {
      scale: "per_100_percent",
    });
    expect(perOne).toMatchObject({
      kind: "estimate",
      valueText: "~1.5M tokens / 1%",
      scale: "per_1_percent",
    });
    expect(perHundred).toMatchObject({
      kind: "estimate",
      valueText: "~150M tokens / 100%",
      scale: "per_100_percent",
    });
  });

  it("restates comparison deltas at the chosen scale", () => {
    const comparison = {
      kind: "comparison" as const,
      currentTokensPerPercent: 3_000_000,
      previousTokensPerPercent: 1_500_000,
      absoluteChange: 1_500_000,
      percentChange: 100,
      direction: "up" as const,
      partial: false,
    };
    expect(
      formatQuotaTokenEfficiencyComparisonDisplay(comparison, "en", undefined, {
        scale: "per_100_percent",
      }),
    ).toMatchObject({
      kind: "comparison",
      deltaText: "+150M tokens / 100%",
      currentText: "~300M tokens / 100%",
      previousText: "~150M tokens / 100%",
    });
  });

  it("prices estimates in USD and IDR at the default 18900 rate", () => {
    expect(
      formatQuotaTokenEfficiencyDisplay(efficiency, "en", undefined, {
        scale: "per_1_percent",
      }),
    ).toMatchObject({
      kind: "estimate",
      rateText: "$1 = Rp 18,900",
      costText: null,
      apiCostText: "~$0.50 (Rp 9.45K)",
      spentText: null,
      apiSpentText: "$2.00 (Rp 37.8K)",
    });
  });

  it("prices estimates in USD and IDR at a configured non-default rate", () => {
    const configured = formatQuotaTokenEfficiencyDisplay(efficiency, "en", undefined, {
      scale: "per_1_percent",
      usdToIdrRate: 20_000,
    });
    expect(configured).toMatchObject({
      kind: "estimate",
      rateText: "$1 = Rp 20,000",
      costText: null,
      apiCostText: "~$0.50 (Rp 10K)",
      spentText: null,
      apiSpentText: "$2.00 (Rp 40K)",
    });
  });
});
