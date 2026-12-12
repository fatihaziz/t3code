import {
  DEFAULT_USAGE_QUOTA_EFFICIENCY_SCALE,
  DEFAULT_USAGE_USD_TO_IDR_RATE,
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
import type { DailyTotals } from "@t3tools/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCompareTotalsCells,
  buildComparisonPairKey,
  buildComparisonSelectionKey,
  buildPairedChartSeries,
  collectDriverEnvironmentPairs,
  collectScopeTargetsForAccount,
  computeCycleUsedDelta,
  createInitialCompareState,
  evaluateUsageComparison,
  filterAndSortQuotaCycles,
  groupProviderWindowEfficiencies,
  resolveAccountWindowEfficiencies,
  resolveCycleEfficiencyPresentation,
  resolveMobileComparisonWindows,
  resolveModelEfficiencyForTokensView,
  resolvePoolWindowEfficiencies,
  resolveUsageSummaryTimeBounds,
  selectShownComparison,
  shiftDayRangeEdge,
  type ComparisonEnvironmentInput,
} from "./usageCompareState";

const DEFAULT_DISPLAY_OPTIONS = {
  scale: DEFAULT_USAGE_QUOTA_EFFICIENCY_SCALE,
  usdToIdrRate: DEFAULT_USAGE_USD_TO_IDR_RATE,
} as const;

function makeSummary(
  sinceDay: string,
  untilDay: string,
  costUsd: number,
  tokens: number,
  options?: { unpricedRecords?: number; records?: number; cached?: number; uncached?: number },
): UsageSummary {
  const unpriced = options?.unpricedRecords ?? 0;
  const records = options?.records ?? 1;
  const cached = options?.cached ?? Math.round(tokens * 0.4);
  const uncached = options?.uncached ?? tokens - cached;
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-12-09T10:00:00.000Z",
    timeZone: "UTC",
    sinceDay: UsageDay.make(sinceDay),
    untilDay: UsageDay.make(untilDay),
    buckets: [
      {
        day: UsageDay.make(sinceDay),
        provider: "codex",
        model: "gpt-5.4",
        records,
        sessions: 1,
        unpricedRecords: unpriced,
        unpricedTokens: unpriced > 0 ? tokens : 0,
        costUsd,
        costSource: unpriced >= records ? "unpriced" : "modelPriced",
        cacheSavingsUsd: costUsd * 0.2,
        totals: {
          uncachedInputTokens: uncached,
          cachedInputTokens: cached,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
      },
    ],
    sources: [
      {
        fingerprint: {
          hostId: "host-1",
          provider: "codex",
          resolvedHomePath: "/home/.codex",
          volumeId: "vol-1",
        },
        status: "ok",
        scannedFiles: 1,
        skippedFiles: 0,
        distinctSessions: 1,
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
  overrides?: Partial<ComparisonEnvironmentInput>,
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

describe("usageCompareState", () => {
  it("resolves Today vs Yesterday and multi-day comparison windows", () => {
    const base = createInitialCompareState(Date.parse("2026-12-09T14:30:00Z"), "UTC");
    expect(base.preset).toBe("off");
    expect(
      resolveMobileComparisonWindows(base, Date.parse("2026-12-09T14:30:00Z"), "UTC"),
    ).toBeNull();

    const today = resolveMobileComparisonWindows(
      { ...base, preset: "today", todayMode: "elapsed" },
      Date.parse("2026-12-09T14:30:00Z"),
      "UTC",
    );
    expect(today?.current.sinceDay).toBe("2026-12-09");
    expect(today?.baseline.sinceDay).toBe("2026-12-08");
    expect(today?.current.durationMs).toBe(today?.baseline.durationMs);
  });

  it("intersects healthy(A) and healthy(B) environments and refuses missing-as-zero", () => {
    const env1 = EnvironmentId.make("e1");
    const env2 = EnvironmentId.make("e2");
    const state = {
      ...createInitialCompareState(Date.parse("2026-12-09T14:30:00Z"), "UTC"),
      preset: "7d" as const,
    };
    const windows = resolveMobileComparisonWindows(
      state,
      Date.parse("2026-12-09T14:30:00Z"),
      "UTC",
    )!;

    const result = evaluateUsageComparison({
      windows,
      environmentsA: [
        makeEnv(env1, makeSummary("2026-12-03", "2026-12-09", 20, 1000)),
        makeEnv(env2, makeSummary("2026-12-03", "2026-12-09", 50, 2000)),
      ],
      environmentsB: [
        makeEnv(env1, makeSummary("2026-11-26", "2026-12-02", 10, 500)),
        makeEnv(env2, null, { isConnected: false }),
      ],
    });

    expect(result.hasComparableEnvironments).toBe(true);
    expect(result.comparableCount).toBe(1);
    expect(result.excludedLabels).toEqual(["Env e2"]);
    expect(result.comparison.costUsd.current).toBe(20);
    expect(result.comparison.costUsd.baseline).toBe(10);
    expect(result.comparison.costUsd.pct).toBe(100);

    const allUnavailable = evaluateUsageComparison({
      windows,
      environmentsA: [makeEnv(env1, makeSummary("2026-12-03", "2026-12-09", 20, 1000))],
      environmentsB: [makeEnv(env1, null, { isConnected: false })],
    });
    expect(allUnavailable.hasComparableEnvironments).toBe(false);
    expect(allUnavailable.comparison.costUsd.state).toBe("unavailable");
    expect(allUnavailable.comparison.costUsd.baseline).toBeNull();
  });

  it("computes unified peak and aligns trailing unequal buckets as null", () => {
    const dayA: DailyTotals[] = [
      {
        day: "2026-12-08",
        costUsd: 5,
        totalTokens: 100,
        byProvider: new Map([["codex", { costUsd: 5, totalTokens: 100 }]]),
      },
      {
        day: "2026-12-09",
        costUsd: 8,
        totalTokens: 200,
        byProvider: new Map([["codex", { costUsd: 8, totalTokens: 200 }]]),
      },
    ];
    const dayB: DailyTotals[] = [
      {
        day: "2026-12-01",
        costUsd: 20,
        totalTokens: 400,
        byProvider: new Map([["codex", { costUsd: 20, totalTokens: 400 }]]),
      },
    ];

    const series = buildPairedChartSeries({
      daysA: ["2026-12-08", "2026-12-09"],
      dailyA: dayA,
      daysB: ["2026-12-01"],
      dailyB: dayB,
      metric: "cost",
    });

    expect(series.peak).toBe(20);
    expect(series.buckets).toHaveLength(2);
    expect(series.buckets[0]?.current?.total).toBe(5);
    expect(series.buckets[0]?.baseline?.total).toBe(20);
    expect(series.buckets[1]?.current?.total).toBe(8);
    expect(series.buckets[1]?.baseline).toBeNull();
  });

  it("adds Cache hit with pp delta while preserving all 6 mobile Totals cells", () => {
    const windows = resolveMobileComparisonWindows(
      { ...createInitialCompareState(Date.parse("2026-12-09T14:30:00Z"), "UTC"), preset: "7d" },
      Date.parse("2026-12-09T14:30:00Z"),
      "UTC",
    )!;
    const evaluated = evaluateUsageComparison({
      windows,
      environmentsA: [
        makeEnv(
          "e1",
          makeSummary("2026-12-03", "2026-12-09", 10, 1000, { cached: 600, uncached: 400 }),
        ),
      ],
      environmentsB: [
        makeEnv(
          "e1",
          makeSummary("2026-11-26", "2026-12-02", 8, 1000, { cached: 400, uncached: 600 }),
        ),
      ],
    });
    const cells = buildCompareTotalsCells({
      merged: evaluated.currentMerged,
      baselineMerged: evaluated.baselineMerged,
      comparison: evaluated.comparison,
      isPast24Hours: false,
      locale: "en",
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
        perActiveHour: (t) => `${t}/h`,
        perActiveDay: (t) => `${t}/d`,
        ratioRawCost: (r) => `${r}x`,
        vsFullRates: "vs full",
        ofObservedInput: (s) => s,
        cacheWrites: (t) => t,
        inclReasoning: (t) => t,
        excludedFromCost: "excluded",
        ofTotalInput: "of total input",
        vsBaseline: (v) => `vs ${v}`,
      },
    });
    expect(cells.map((c) => c.id)).toEqual([
      "processedTokens",
      "cacheSavings",
      "cacheHit",
      "cachedInput",
      "uncachedInput",
      "output",
      "unpriced",
    ]);
    const cacheHit = cells.find((c) => c.id === "cacheHit");
    expect(cacheHit?.delta?.kind).toBe("percent");
    expect(cacheHit?.delta?.pp).toBeCloseTo(20, 5);
  });

  it("computes cycle pp deltas only within matching accountScopeKey epochs", () => {
    const makeCycle = (
      id: number,
      epoch: string,
      usedPercent: number,
      startedAt: string,
    ): UsageQuotaCycle => ({
      id,
      sourceKind: "provider",
      scopeTargetKey: "provider:inst1",
      accountScopeKey: epoch,
      driver: ProviderDriverKind.make("antigravity"),
      windowId: "gemini-weekly",
      windowKind: "weekly",
      windowLabel: "Gemini Weekly",
      resetsAt: "2026-12-10T00:00:00Z",
      windowDurationMins: 10080,
      startedAt,
      closedAt: startedAt,
      peakUsedPercent: usedPercent,
      lastUsedPercent: usedPercent,
      lastObservedAt: startedAt,
      sampleCount: 3,
      completeness: "complete",
      msBeforeReset: 300_000,
      observationBadgeKind: "atReset",
      observationLabel: "At reset",
      capacityStatus: "unavailable",
    });

    const sorted = filterAndSortQuotaCycles(
      [
        makeCycle(1, "epoch-1", 40, "2026-11-25T00:00:00Z"),
        makeCycle(2, "epoch-2", 52, "2026-12-02T00:00:00Z"),
        makeCycle(3, "epoch-2", 65, "2026-12-09T00:00:00Z"),
      ],
      "gemini-weekly",
      "weekly",
    );
    expect(sorted.map((c) => c.id)).toEqual([3, 2, 1]);
    expect(computeCycleUsedDelta(sorted, 0)?.pp).toBe(13);
    expect(computeCycleUsedDelta(sorted, 1)).toBeNull();
    expect(computeCycleUsedDelta(sorted, 2)).toBeNull();
  });

  it("resolves provider scope targets for native LimitAccount", () => {
    const envId = EnvironmentId.make("env-1");
    const instId = ProviderInstanceId.make("antigravity-main");
    const presentations: LimitPresentations = new Map([
      [
        envId,
        {
          entry: { target: { label: "Local" } },
          serverConfig: {
            providers: [
              {
                driver: ProviderDriverKind.make("antigravity"),
                instanceId: instId,
                displayName: "Antigravity",
                enabled: true,
                installed: true,
                version: "1.0.0",
                status: "ready",
                auth: { status: "authenticated", type: "oauth", label: "Pro" },
                checkedAt: "2026-12-09T00:00:00Z",
                slashCommands: [],
                skills: [],
                models: [],
                usageLimits: {
                  checkedAt: "2026-12-09T00:00:00Z",
                  windows: [],
                },
              },
            ],
            usageLimitSources: [],
          },
        },
      ],
    ]);
    const account: LimitAccount = {
      key: `${envId}:${instId}`,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      email: undefined,
      plan: "Pro",
      accentColor: undefined,
      environments: [{ environmentId: envId, label: "Local" }],
      sourceLabel: null,
      redeem: { environmentId: envId, input: { instanceId: instId } },
      limits: { checkedAt: "2026-12-09T00:00:00Z", windows: [] },
    };

    const targets = collectScopeTargetsForAccount(presentations, account);
    expect(targets).toHaveLength(1);
    expect([...targets[0]!.scopeTargetKeys]).toEqual([`provider:${instId}`]);
  });

  it("keeps custom date range endpoints ordered when shifting", () => {
    const max = UsageDay.make("2026-12-09");
    const initial = {
      sinceDay: UsageDay.make("2026-12-05"),
      untilDay: UsageDay.make("2026-12-07"),
    };
    expect(shiftDayRangeEdge(initial, "sinceDay", 5, max)).toEqual({
      sinceDay: UsageDay.make("2026-12-09"),
      untilDay: UsageDay.make("2026-12-09"),
    });
    expect(shiftDayRangeEdge(initial, "untilDay", -5, max)).toEqual({
      sinceDay: UsageDay.make("2026-12-02"),
      untilDay: UsageDay.make("2026-12-02"),
    });
  });

  it("gates shown comparison on pairKey so 7d->30d never mixes A(30d) with B(7d)", () => {
    const nowMs = Date.parse("2026-12-09T14:30:00Z");
    const base = createInitialCompareState(nowMs, "UTC");
    const w7 = resolveMobileComparisonWindows({ ...base, preset: "7d" }, nowMs, "UTC")!;
    const w30 = resolveMobileComparisonWindows({ ...base, preset: "30d" }, nowMs, "UTC")!;
    const selKey = buildComparisonSelectionKey(null);
    const key7 = buildComparisonPairKey(w7, selKey);
    const key30 = buildComparisonPairKey(w30, selKey);

    const step1 = selectShownComparison({
      pairKey: key7,
      selectionKey: selKey,
      windows: w7,
      currentEnvironments: [makeEnv("e1", makeSummary("2026-12-03", "2026-12-09", 15, 300))],
      baselineEnvironments: [makeEnv("e1", makeSummary("2026-11-26", "2026-12-02", 10, 200))],
      currentPending: false,
      baselinePending: false,
      lastSettled: null,
    });
    expect(step1.display.showingKept).toBe(false);
    expect(step1.display.shown?.comparison.costUsd.current).toBe(15);
    expect(step1.display.shown?.comparison.costUsd.baseline).toBe(10);

    // Switch 7d -> 30d while baseline 30d is still pending: keeps matched 7d pair intact.
    const step2 = selectShownComparison({
      pairKey: key30,
      selectionKey: selKey,
      windows: w30,
      currentEnvironments: [makeEnv("e1", makeSummary("2026-11-10", "2026-12-09", 90, 900))],
      baselineEnvironments: [makeEnv("e1", null, { isPending: true })],
      currentPending: false,
      baselinePending: true,
      lastSettled: step1.nextSettled,
    });
    expect(step2.display.showingKept).toBe(true);
    expect(step2.display.baselineLoading).toBe(true);
    expect(step2.display.shown?.windows.preset).toBe("7d");
    expect(step2.display.shown?.comparison.costUsd.current).toBe(15);
    expect(step2.display.shown?.comparison.costUsd.baseline).toBe(10);

    // First-load race: no settled pair yet, A ready, B loading -> shows currentOnlyMerged without $0 baseline.
    const firstLoad = selectShownComparison({
      pairKey: key30,
      selectionKey: selKey,
      windows: w30,
      currentEnvironments: [makeEnv("e1", makeSummary("2026-11-10", "2026-12-09", 90, 900))],
      baselineEnvironments: [makeEnv("e1", null, { isPending: true })],
      currentPending: false,
      baselinePending: true,
      lastSettled: null,
    });
    expect(firstLoad.display.shown).toBeNull();
    expect(firstLoad.display.baselineLoading).toBe(true);
    expect(firstLoad.display.currentOnlyMerged?.costUsd).toBe(90);
  });

  it("renders Unpriced instead of $0.00 for cacheSavings when unpriced records yield state='unpriced'", () => {
    const windows = resolveMobileComparisonWindows(
      { ...createInitialCompareState(Date.parse("2026-12-09T12:00:00Z"), "UTC"), preset: "7d" },
      Date.parse("2026-12-09T12:00:00Z"),
      "UTC",
    )!;
    const evaluated = evaluateUsageComparison({
      windows,
      environmentsA: [
        makeEnv(
          "e1",
          makeSummary("2026-12-03", "2026-12-09", 0, 500, { records: 2, unpricedRecords: 2 }),
        ),
      ],
      environmentsB: [
        makeEnv(
          "e1",
          makeSummary("2026-11-26", "2026-12-02", 0, 400, { records: 2, unpricedRecords: 2 }),
        ),
      ],
    });
    expect(evaluated.comparison.cacheSavingsUsd.state).toBe("unpriced");
    const cells = buildCompareTotalsCells({
      merged: evaluated.currentMerged,
      baselineMerged: evaluated.baselineMerged,
      comparison: evaluated.comparison,
      isPast24Hours: false,
      locale: "en",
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
        perActiveHour: (t) => `${t}/h`,
        perActiveDay: (t) => `${t}/d`,
        ratioRawCost: (r) => `${r}x`,
        vsFullRates: "vs full",
        ofObservedInput: (s) => s,
        cacheWrites: (t) => t,
        inclReasoning: (t) => t,
        excludedFromCost: "excluded",
        ofTotalInput: "of total input",
        vsBaseline: (v) => `vs ${v}`,
      },
    });
    const savingsCell = cells.find((c) => c.id === "cacheSavings");
    expect(savingsCell?.value).toBe("Unpriced");
    expect(savingsCell?.baselineValue).toBe("vs Unpriced");
  });

  it("collects unique driver-environment pairs and resolves pool and account window efficiencies", () => {
    const env1 = EnvironmentId.make("env-1");
    const env2 = EnvironmentId.make("env-2");
    const instA = ProviderInstanceId.make("claude-a");
    const instB = ProviderInstanceId.make("claude-b");
    const limitsA = {
      checkedAt: "2026-12-09T10:00:00Z",
      windows: [
        {
          id: "five_hour",
          kind: "session" as const,
          label: "5h session",
          usedPercent: 10,
          resetsAt: "2026-12-09T15:00:00Z",
        },
      ],
    };
    const limitsB = {
      checkedAt: "2026-12-09T10:00:00Z",
      windows: [
        {
          id: "five_hour",
          kind: "session" as const,
          label: "5h session",
          usedPercent: 25,
          resetsAt: "2026-12-09T15:00:00Z",
        },
      ],
    };

    const presentations: LimitPresentations = new Map([
      [
        env1,
        {
          entry: { target: { label: "Laptop" } },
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
                checkedAt: "2026-12-09T10:00:00Z",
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
                checkedAt: "2026-12-09T10:00:00Z",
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
      [
        env2,
        {
          entry: { target: { label: "Remote" } },
          serverConfig: {
            providers: [],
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
      environments: [{ environmentId: env1, label: "Laptop" }],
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
      environments: [{ environmentId: env1, label: "Laptop" }],
      sourceLabel: null,
      redeem: { environmentId: env1, input: { instanceId: instB } },
      limits: limitsB,
    };

    const multiPoolWindow: LimitPoolWindow = {
      id: "five_hour",
      kind: "session",
      label: "5h session",
      remainingPercent: 80,
      usedPercent: 20,
      pace: "on",
      paceRemainingPercent: 80,
      columns: [
        { account: accountA, window: limitsA.windows[0]!, refillPercent: 0 },
        { account: accountB, window: limitsB.windows[0]!, refillPercent: 0 },
        { account: accountB, window: null },
      ],
      members: [
        { account: accountA, window: limitsA.windows[0]!, refillPercent: 0 },
        { account: accountB, window: limitsB.windows[0]!, refillPercent: 0 },
      ],
      resets: [],
    };

    expect(
      collectDriverEnvironmentPairs(presentations, [
        { driver: ProviderDriverKind.make("claudeAgent"), windows: [multiPoolWindow] },
      ]),
    ).toEqual([{ environmentId: env1, driver: ProviderDriverKind.make("claudeAgent") }]);

    const historyEnv1: UsageQuotaHistory = {
      trackingSince: "2026-12-01T00:00:00Z",
      capacityStatus: "unavailable",
      generatedAt: "2026-12-09T10:00:00Z",
      scopes: [],
      cycles: [],
      snapshots: [],
      windowEfficiencies: [
        {
          sourceKind: "provider",
          scopeTargetKey: `provider:${instA}`,
          accountScopeKey: "epoch-a",
          driver: ProviderDriverKind.make("claudeAgent"),
          windowId: "five_hour",
          windowKind: "session",
          windowLabel: "5h session",
          resetsAt: "2026-12-09T15:00:00Z",
          windowDurationMins: 300,
          usedPercent: 10,
          tokenEfficiency: {
            kind: "estimate",
            tokensPerPercent: 1_800_000,
            tokens: 18_000_000,
            percentUsed: 10,
            windowStart: "2026-12-09T10:00:00Z",
            windowEnd: "2026-12-09T12:00:00Z",
          },
        },
        {
          sourceKind: "provider",
          scopeTargetKey: `provider:${instB}`,
          accountScopeKey: "epoch-b",
          driver: ProviderDriverKind.make("claudeAgent"),
          windowId: "five_hour",
          windowKind: "session",
          windowLabel: "5h session",
          resetsAt: "2026-12-09T15:00:00Z",
          windowDurationMins: 300,
          usedPercent: 25,
          tokenEfficiency: {
            kind: "unavailable",
            reason: "usage_outside_t3",
          },
        },
      ],
    };

    const quotaHistoryByEnvironment = new Map([[env1, { history: historyEnv1 }]]);
    const poolEntries = resolvePoolWindowEfficiencies({
      presentations,
      pool: multiPoolWindow,
      quotaHistoryByEnvironment,
      formatAccountLabel: (acc) => acc.displayName ?? acc.driver,
    });
    expect(poolEntries).toHaveLength(2);
    expect(poolEntries[0]?.accountLabel).toBe("Work Claude");
    expect(poolEntries[0]?.showAccountLabel).toBe(true);
    expect(
      formatQuotaTokenEfficiencyDisplay(
        poolEntries[0]!.efficiency,
        "en",
        undefined,
        DEFAULT_DISPLAY_OPTIONS,
      ),
    ).toMatchObject({
      kind: "estimate",
      label: "Estimated",
      valueText: "~1.8M tokens / 1%",
      text: "Estimated: ~1.8M tokens / 1%",
    });
    expect(poolEntries[1]?.accountLabel).toBe("Personal Claude");
    expect(poolEntries[1]?.showAccountLabel).toBe(true);
    expect(
      formatQuotaTokenEfficiencyDisplay(
        poolEntries[1]!.efficiency,
        "en",
        undefined,
        DEFAULT_DISPLAY_OPTIONS,
      ),
    ).toMatchObject({
      kind: "unavailable",
      reasonText: "Usage outside T3 likely",
    });

    const singleWindow: LimitPoolWindow = {
      ...multiPoolWindow,
      columns: [{ account: accountA, window: limitsA.windows[0]!, refillPercent: 0 }],
      members: [{ account: accountA, window: limitsA.windows[0]!, refillPercent: 0 }],
    };
    const singlePoolEntries = resolvePoolWindowEfficiencies({
      presentations,
      pool: singleWindow,
      quotaHistoryByEnvironment,
      formatAccountLabel: (acc) => acc.displayName ?? acc.driver,
    });
    expect(singlePoolEntries).toHaveLength(1);
    expect(singlePoolEntries[0]?.showAccountLabel).toBe(false);

    const accountEntries = resolveAccountWindowEfficiencies({
      presentations,
      account: accountA,
      windowId: "five_hour",
      quotaHistoryByEnvironment,
      formatAccountLabel: (acc) => acc.displayName ?? acc.driver,
    });
    expect(accountEntries).toHaveLength(1);
    expect(accountEntries[0]?.showAccountLabel).toBe(false);
    expect(accountEntries[0]?.efficiency.kind).toBe("estimate");
  });

  it("resolves open and closed cycle presentations with partial comparisons and badge agreement", () => {
    const previousCompleted: UsageQuotaCycle = {
      id: 1,
      sourceKind: "provider",
      driver: ProviderDriverKind.make("antigravity"),
      accountScopeKey: "epoch-1",
      scopeTargetKey: "provider:ag-main",
      windowId: "gemini-5h",
      windowKind: "session",
      windowLabel: "Gemini 5-hour",
      windowDurationMins: 300,
      startedAt: "2026-12-09T00:00:00Z",
      resetsAt: "2026-12-09T05:00:00Z",
      closedAt: "2026-12-09T05:00:00Z",
      lastObservedAt: "2026-12-09T04:55:00Z",
      lastUsedPercent: 40,
      peakUsedPercent: 40,
      sampleCount: 10,
      completeness: "complete",
      msBeforeReset: 300_000,
      observationBadgeKind: "atReset",
      observationLabel: "At reset",
      capacityStatus: "unavailable",
      tokenEfficiency: {
        kind: "estimate",
        tokensPerPercent: 2_000_000,
        tokens: 80_000_000,
        percentUsed: 40,
        windowStart: "2026-12-09T00:00:00Z",
        windowEnd: "2026-12-09T05:00:00Z",
      },
    };
    const openCycle: UsageQuotaCycle = {
      ...previousCompleted,
      id: 2,
      startedAt: "2026-12-09T05:00:00Z",
      resetsAt: "2026-12-09T10:00:00Z",
      closedAt: null,
      lastObservedAt: "2026-12-09T07:00:00Z",
      lastUsedPercent: 20,
      peakUsedPercent: 20,
      tokenEfficiency: { kind: "unavailable", reason: "incomplete_history" },
    };
    const liveWindow: UsageQuotaWindowEfficiency = {
      sourceKind: "provider",
      scopeTargetKey: "provider:ag-main",
      accountScopeKey: "epoch-1",
      driver: ProviderDriverKind.make("antigravity"),
      windowId: "gemini-5h",
      windowKind: "session",
      windowLabel: "Gemini 5-hour",
      resetsAt: "2026-12-09T10:00:00Z",
      windowDurationMins: 300,
      usedPercent: 20,
      tokenEfficiency: {
        kind: "estimate",
        tokensPerPercent: 2_400_000,
        tokens: 48_000_000,
        percentUsed: 20,
        windowStart: "2026-12-09T05:00:00Z",
        windowEnd: "2026-12-09T10:00:00Z",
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
      absoluteChange: 400_000,
      partial: true,
    });
    expect(
      formatQuotaTokenEfficiencyComparisonDisplay(
        openPresentation.comparison,
        "en",
        undefined,
        DEFAULT_DISPLAY_OPTIONS,
      ),
    ).toMatchObject({
      kind: "comparison",
      deltaText: "+0.4M tokens / 1%",
      scopeLabel: "So far vs previous full cycle",
    });

    const firstPresentation = resolveCycleEfficiencyPresentation({
      cycle: previousCompleted,
      allCycles: cycles,
      index: 1,
      liveWindowEfficiencies: [liveWindow],
    });
    expect(firstPresentation.isSoFar).toBe(false);
    expect(firstPresentation.comparison).toEqual({
      kind: "not_comparable",
      reason: "no_previous_cycle",
    });

    const contradictoryClosed: UsageQuotaCycle = {
      ...previousCompleted,
      id: 3,
      completeness: "complete",
      tokenEfficiency: { kind: "unavailable", reason: "incomplete_history" },
    };
    const closedPresentation = resolveCycleEfficiencyPresentation({
      cycle: contradictoryClosed,
      allCycles: [contradictoryClosed],
      index: 0,
    });
    expect(closedPresentation.completeness).toBe("partial");
  });

  it("groups provider window efficiencies by pool and resolves per-model tokens/1% with compare", () => {
    const env1 = EnvironmentId.make("env-1");
    const env2 = EnvironmentId.make("env-2");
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

    const groups = groupProviderWindowEfficiencies(
      "antigravity",
      currentMap,
      new Map([
        [env1, "Laptop"],
        [env2, "Desktop"],
      ]),
    );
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
    expect(
      formatQuotaModelTokenEfficiencyDisplay(
        pureModel.efficiency,
        "en",
        undefined,
        DEFAULT_DISPLAY_OPTIONS,
      ),
    ).toMatchObject({
      kind: "estimate",
      valueText: "~1.8M tokens / 1%",
    });
    expect(pureModel.comparison).toMatchObject({
      kind: "comparison",
      direction: "up",
      absoluteChange: 300_000,
      partial: false,
    });

    const mixedModel = resolveModelEfficiencyForTokensView({
      provider: "antigravity",
      model: "claude-sonnet-4",
      currentHistoryByEnvironment: currentMap,
    });
    expect(mixedModel.efficiency).toEqual({ kind: "unavailable", reason: "mixed_usage" });

    const noPoolModel = resolveModelEfficiencyForTokensView({
      provider: "grok",
      model: "grok-4",
      currentHistoryByEnvironment: currentMap,
    });
    expect(noPoolModel.efficiency).toEqual({ kind: "unavailable", reason: "no_quota_pool" });

    const bounds = resolveUsageSummaryTimeBounds({
      sinceDay: UsageDay.make("2026-12-01"),
      untilDay: UsageDay.make("2026-12-09"),
      timeZone: "UTC",
    });
    expect(bounds.sinceTime).toBe("2026-12-01T00:00:00.000Z");
    expect(bounds.untilTime).toBe("2026-12-10T00:00:00.000Z");
  });

  it("scales quota efficiency by 100x between per-1% and per-100%", () => {
    const efficiency = {
      kind: "estimate",
      tokensPerPercent: 2_000_000,
      tokens: 20_000_000,
      percentUsed: 10,
      windowStart: "2026-12-01T00:00:00.000Z",
      windowEnd: "2026-12-02T00:00:00.000Z",
      costUsd: 12.5,
      costUsdPerPercent: 1.25,
    } as const;
    const perOne = formatQuotaTokenEfficiencyDisplay(efficiency, "en-US", undefined, {
      scale: "per_1_percent",
      usdToIdrRate: 18_900,
    });
    const perHundred = formatQuotaTokenEfficiencyDisplay(efficiency, "en-US", undefined, {
      scale: "per_100_percent",
      usdToIdrRate: 18_900,
    });
    expect(perOne.kind).toBe("estimate");
    expect(perHundred.kind).toBe("estimate");
    if (perOne.kind !== "estimate" || perHundred.kind !== "estimate") return;

    const magnitude = (text: string): number => {
      const match = /~([\d.]+)([KMB]) tokens/.exec(text);
      if (match === null) throw new Error(`Unexpected efficiency text: ${text}`);
      const unit = { K: 1_000, M: 1_000_000, B: 1_000_000_000 }[match[2]!] ?? 1;
      return Number(match[1]) * unit;
    };

    expect(magnitude(perOne.valueText)).toBe(2_000_000);
    expect(magnitude(perHundred.valueText)).toBe(200_000_000);
    expect(magnitude(perHundred.valueText) / magnitude(perOne.valueText)).toBe(100);
    expect(perOne.valueText).toContain("/ 1%");
    expect(perHundred.valueText).toContain("/ 100%");

    const comparison = {
      kind: "comparison",
      direction: "up",
      absoluteChange: 1_000_000,
      percentChange: 100,
      currentTokensPerPercent: 2_000_000,
      previousTokensPerPercent: 1_000_000,
      partial: false,
    } as const;
    expect(
      formatQuotaTokenEfficiencyComparisonDisplay(comparison, "en-US", undefined, {
        scale: "per_1_percent",
      }),
    ).toMatchObject({ currentText: "~2M tokens / 1%" });
    expect(
      formatQuotaTokenEfficiencyComparisonDisplay(comparison, "en-US", undefined, {
        scale: "per_100_percent",
      }),
    ).toMatchObject({ currentText: "~200M tokens / 100%" });
  });

  it("formats USD and IDR with the default and configured rates", () => {
    const efficiency = {
      kind: "estimate",
      tokensPerPercent: 2_000_000,
      tokens: 20_000_000,
      percentUsed: 10,
      windowStart: "2026-12-01T00:00:00.000Z",
      windowEnd: "2026-12-02T00:00:00.000Z",
      costUsd: 12.5,
      costUsdPerPercent: 1.25,
    } as const;
    expect(formatQuotaTokenEfficiencyDisplay(efficiency, "en-US")).toMatchObject({
      kind: "estimate",
      costText: null,
      apiCostText: "~$1.25 (Rp 23.6K)",
      spentText: null,
      apiSpentText: "$12.50 (Rp 236K)",
      rateText: "$1 = Rp 18,900",
    });
    expect(
      formatQuotaTokenEfficiencyDisplay(efficiency, "en-US", undefined, {
        usdToIdrRate: 16_500,
      }),
    ).toMatchObject({
      kind: "estimate",
      costText: null,
      apiCostText: "~$1.25 (Rp 20.6K)",
      spentText: null,
      apiSpentText: "$12.50 (Rp 206K)",
      rateText: "$1 = Rp 16,500",
    });

    expect(
      formatQuotaModelTokenEfficiencyDisplay(
        {
          kind: "estimate",
          tokensPerPercent: 2_000_000,
          tokens: 20_000_000,
          percentUsed: 10,
          pureIntervals: 3,
          totalIntervals: 3,
          costUsd: 12.5,
          costUsdPerPercent: 1.25,
        },
        "en-US",
        undefined,
        { scale: "per_100_percent", usdToIdrRate: 16_500 },
      ),
    ).toMatchObject({
      kind: "estimate",
      valueText: "~200M tokens / 100%",
      costText: null,
      apiCostText: "~$125.00 (Rp 2.06M)",
      spentText: null,
      apiSpentText: "$12.50 (Rp 206K)",
      rateText: "$1 = Rp 16,500",
    });
  });
});
