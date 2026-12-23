import { describe, expect, it } from "vite-plus/test";

import {
  classifyQuotaPoolKey,
  computePoolPace,
  evaluateGroupQuota,
  formatGroupSpendIdr,
  reconcileGroupTotals,
  type ReconcilableGroup,
} from "./groupMetrics.ts";

describe("classifyQuotaPoolKey", () => {
  it("splits Antigravity Gemini and 3p pools by model, prefix, and label", () => {
    expect(classifyQuotaPoolKey("antigravity", "gemini-2.5-pro")).toBe("gemini");
    expect(classifyQuotaPoolKey("antigravity", "google/gemini-3-flash")).toBe("gemini");
    expect(classifyQuotaPoolKey("antigravity", "gemini-weekly")).toBe("gemini");
    expect(classifyQuotaPoolKey("antigravity", "Gemini Weekly")).toBe("gemini");
    expect(classifyQuotaPoolKey("antigravity", "session")).toBe("gemini");
    expect(classifyQuotaPoolKey("antigravity", "weekly")).toBe("gemini");
    expect(classifyQuotaPoolKey("antigravity-cli", "gemini-2.5-flash")).toBe("gemini");

    expect(classifyQuotaPoolKey("antigravity", "claude-sonnet-4")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "anthropic/claude-opus-4")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "gpt-5")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "openai/o3-mini")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "o1-preview")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "o4-mini")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "3p-weekly")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "Claude and GPT weekly")).toBe("3p");
    expect(classifyQuotaPoolKey("antigravity", "Claude · Weekly")).toBe("3p");
  });

  it("returns default for missing/unknown Antigravity buckets and other drivers", () => {
    expect(classifyQuotaPoolKey("antigravity", null)).toBe("default");
    expect(classifyQuotaPoolKey("antigravity", "")).toBe("default");
    expect(classifyQuotaPoolKey("antigravity", "custom-model")).toBe("default");
    expect(classifyQuotaPoolKey("codex", "gpt-5")).toBe("default");
    expect(classifyQuotaPoolKey("claudeAgent", "claude-opus-4")).toBe("default");
    expect(classifyQuotaPoolKey("opencode", "gemini-2.5-pro")).toBe("default");
  });
});

describe("computePoolPace", () => {
  const nowMs = Date.parse("2026-12-23T12:00:00.000Z");

  it("computes hoursUntilReset, budgetPerHour, burnPerHour, paceMultiplier, and hoursUntilEmpty", () => {
    const result = computePoolPace({
      remainingPercent: 50,
      resetsAt: "2026-12-23T22:00:00.000Z", // 10h ahead
      nowMs,
      hourlyBurn6h: [
        { percentBurned: 10 },
        { percentBurned: 5 },
        { percentBurned: 15 },
        { percentBurned: 10 },
      ],
    });

    expect(result).toEqual({
      hoursUntilReset: 10,
      budgetPerHour: 5,
      burnPerHour: 10,
      paceMultiplier: 2,
      hoursUntilEmpty: 5,
    });
  });

  it("applies reservePercent before budget and empty estimates", () => {
    const result = computePoolPace({
      remainingPercent: 30,
      reservePercent: 10,
      resetsAt: "2026-12-23T22:00:00.000Z", // 10h ahead
      nowMs,
      hourlyBurn6h: [{ percentBurned: 4 }],
    });

    expect(result).toEqual({
      hoursUntilReset: 10,
      budgetPerHour: 2,
      burnPerHour: 4,
      paceMultiplier: 2,
      hoursUntilEmpty: 5,
    });
  });

  it("handles empty burn history and zero burn without NaN or Infinity", () => {
    const empty = computePoolPace({
      remainingPercent: 40,
      resetsAt: "2026-12-23T20:00:00.000Z",
      nowMs,
      hourlyBurn6h: [],
    });
    expect(empty).toEqual({
      hoursUntilReset: 8,
      budgetPerHour: 5,
      burnPerHour: null,
      paceMultiplier: null,
      hoursUntilEmpty: null,
    });

    const zeroBurn = computePoolPace({
      remainingPercent: 40,
      resetsAt: "2026-12-23T20:00:00.000Z",
      nowMs,
      hourlyBurn6h: [{ percentBurned: 0 }, { percentBurned: 0 }],
    });
    expect(zeroBurn).toEqual({
      hoursUntilReset: 8,
      budgetPerHour: 5,
      burnPerHour: 0,
      paceMultiplier: 0,
      hoursUntilEmpty: null,
    });
  });

  it("handles past resetsAt and clock skew safely", () => {
    const past = computePoolPace({
      remainingPercent: 20,
      resetsAt: "2026-12-23T11:00:00.000Z", // 1h in the past
      nowMs,
      hourlyBurn6h: [{ percentBurned: 5 }],
    });
    expect(past).toEqual({
      hoursUntilReset: 0,
      budgetPerHour: null,
      burnPerHour: 5,
      paceMultiplier: null,
      hoursUntilEmpty: 4,
    });

    const exact = computePoolPace({
      remainingPercent: 0,
      resetsAt: "2026-12-23T12:00:00.000Z",
      nowMs,
      hourlyBurn6h: [{ percentBurned: 5 }],
    });
    expect(exact).toEqual({
      hoursUntilReset: 0,
      budgetPerHour: null,
      burnPerHour: 5,
      paceMultiplier: null,
      hoursUntilEmpty: 0,
    });
  });

  it("handles null and non-finite inputs safely", () => {
    const result = computePoolPace({
      remainingPercent: Number.NaN,
      resetsAt: "not-a-date",
      nowMs: Number.POSITIVE_INFINITY,
      hourlyBurn6h: [{ percentBurned: Number.NaN }, { percentBurned: Number.POSITIVE_INFINITY }],
    });
    expect(result).toEqual({
      hoursUntilReset: null,
      budgetPerHour: null,
      burnPerHour: null,
      paceMultiplier: null,
      hoursUntilEmpty: null,
    });

    const zeroRemaining = computePoolPace({
      remainingPercent: 0,
      resetsAt: "2026-12-23T22:00:00.000Z",
      nowMs,
      hourlyBurn6h: [{ percentBurned: 2 }],
    });
    expect(zeroRemaining).toEqual({
      hoursUntilReset: 10,
      budgetPerHour: 0,
      burnPerHour: 2,
      paceMultiplier: null,
      hoursUntilEmpty: 0,
    });
  });
});

describe("evaluateGroupQuota", () => {
  it("transitions across ok, warn, and over at exact thresholds", () => {
    expect(
      evaluateGroupQuota({ kind: "weekly_percent", limit: 100, usedValue: 79.9 }),
    ).toMatchObject({
      ratio: 0.799,
      status: "ok",
    });

    expect(evaluateGroupQuota({ kind: "period_usd", limit: 50, usedValue: 40 })).toEqual({
      kind: "period_usd",
      usedValue: 40,
      limit: 50,
      ratio: 0.8,
      percent: 80,
      status: "warn",
    });

    expect(
      evaluateGroupQuota({ kind: "period_idr", limit: 1_000_000, usedValue: 999_000 }),
    ).toMatchObject({
      status: "warn",
    });

    expect(evaluateGroupQuota({ kind: "period_tokens", limit: 1_000, usedValue: 1_000 })).toEqual({
      kind: "period_tokens",
      usedValue: 1_000,
      limit: 1_000,
      ratio: 1,
      percent: 100,
      status: "over",
    });

    expect(
      evaluateGroupQuota({ kind: "period_usd", limit: 20, warnPercent: 60, usedValue: 12 }),
    ).toMatchObject({
      percent: 60,
      status: "warn",
    });

    expect(evaluateGroupQuota({ kind: "weekly_percent", limit: 40, usedValue: 50 })).toMatchObject({
      ratio: 1.25,
      percent: 125,
      status: "over",
    });
  });

  it("handles zero, negative, and non-finite limits safely", () => {
    expect(evaluateGroupQuota({ kind: "period_usd", limit: 0, usedValue: 12 })).toEqual({
      kind: "period_usd",
      usedValue: 12,
      limit: 0,
      ratio: 0,
      percent: 0,
      status: "ok",
    });

    expect(evaluateGroupQuota({ kind: "period_usd", limit: -10, usedValue: 5 })).toEqual({
      kind: "period_usd",
      usedValue: 5,
      limit: 0,
      ratio: 0,
      percent: 0,
      status: "ok",
    });

    expect(
      evaluateGroupQuota({ kind: "period_tokens", limit: Number.NaN, usedValue: Number.NaN }),
    ).toEqual({
      kind: "period_tokens",
      usedValue: 0,
      limit: 0,
      ratio: 0,
      percent: 0,
      status: "ok",
    });
  });
});

describe("formatGroupSpendIdr", () => {
  it("converts USD using the provided rate and guards invalid values", () => {
    expect(formatGroupSpendIdr(1.5, 16_000)).toBe("Rp 24K");
    expect(formatGroupSpendIdr(0, 16_000)).toBe("Rp 0");
    expect(formatGroupSpendIdr(10, 0)).toBe("Rp 0");
    expect(formatGroupSpendIdr(Number.NaN, 16_000)).toBe("Rp 0");
    expect(formatGroupSpendIdr(10, Number.POSITIVE_INFINITY)).toBe("Rp 0");
  });
});

describe("reconcileGroupTotals", () => {
  it("sums grouped and ungrouped buckets into matching combined totals", () => {
    const groups: ReadonlyArray<ReconcilableGroup> = [
      {
        groupId: "group-a",
        threadCount: 3,
        totalAgentTimeMs: 100_000,
        todayAgentTimeMs: 20_000,
        windowAgentTimeMs: 60_000,
        tokens: { input: 1_000, cached: 500, output: 200, reasoning: 50 },
        apiCostUsd: 1.5,
        subscriptionShares: [
          {
            scopeTargetKey: "provider:antigravity",
            driver: "antigravity",
            poolKey: "gemini",
            label: "Gemini",
            percentOfPool: 12,
            estimatedUsd: 2.4,
          },
          {
            scopeTargetKey: "provider:antigravity",
            driver: "antigravity",
            poolKey: "3p",
            label: "Claude / GPT",
            percentOfPool: null,
            estimatedUsd: null,
          },
        ],
      },
      {
        groupId: "group-b",
        threadCount: 2,
        totalAgentTimeMs: 50_000,
        todayAgentTimeMs: 10_000,
        windowAgentTimeMs: 40_000,
        tokens: { input: 400, cached: 100, output: 100, reasoning: 25 },
        apiCostUsd: 0.5,
        subscriptionShares: [
          {
            scopeTargetKey: "provider:codex",
            driver: "codex",
            poolKey: "default",
            label: "Codex",
            percentOfPool: 5,
            estimatedUsd: 1.0,
          },
        ],
      },
      {
        groupId: null,
        threadCount: 4,
        totalAgentTimeMs: 30_000,
        todayAgentTimeMs: 5_000,
        windowAgentTimeMs: 15_000,
        tokens: { input: 600, cached: 200, output: 150, reasoning: 0 },
        apiCostUsd: 0.75,
        subscriptionShares: [
          {
            scopeTargetKey: "provider:antigravity",
            driver: "antigravity",
            poolKey: "gemini",
            label: "Gemini",
            percentOfPool: 3,
            estimatedUsd: 0.6,
          },
        ],
      },
    ];

    const reconciled = reconcileGroupTotals(groups);
    expect(reconciled.grouped).toEqual({
      groupCount: 2,
      threadCount: 5,
      totalAgentTimeMs: 150_000,
      todayAgentTimeMs: 30_000,
      windowAgentTimeMs: 100_000,
      tokens: { input: 1_400, cached: 600, output: 300, reasoning: 75 },
      apiCostUsd: 2,
      subscriptionEstimatedUsd: 3.4,
      totalEstimatedUsd: 5.4,
    });
    expect(reconciled.ungrouped).toEqual({
      groupCount: 1,
      threadCount: 4,
      totalAgentTimeMs: 30_000,
      todayAgentTimeMs: 5_000,
      windowAgentTimeMs: 15_000,
      tokens: { input: 600, cached: 200, output: 150, reasoning: 0 },
      apiCostUsd: 0.75,
      subscriptionEstimatedUsd: 0.6,
      totalEstimatedUsd: 1.35,
    });
    expect(reconciled.total).toEqual({
      groupCount: 3,
      threadCount: 9,
      totalAgentTimeMs: 180_000,
      todayAgentTimeMs: 35_000,
      windowAgentTimeMs: 115_000,
      tokens: { input: 2_000, cached: 800, output: 450, reasoning: 75 },
      apiCostUsd: 2.75,
      subscriptionEstimatedUsd: 4,
      totalEstimatedUsd: 6.75,
    });
  });

  it("returns zero buckets for empty input", () => {
    const empty = {
      groupCount: 0,
      threadCount: 0,
      totalAgentTimeMs: 0,
      todayAgentTimeMs: 0,
      windowAgentTimeMs: 0,
      tokens: { input: 0, cached: 0, output: 0, reasoning: 0 },
      apiCostUsd: 0,
      subscriptionEstimatedUsd: 0,
      totalEstimatedUsd: 0,
    };
    expect(reconcileGroupTotals([])).toEqual({
      grouped: empty,
      ungrouped: empty,
      total: empty,
    });
  });
});
