import { describe, expect, it } from "vite-plus/test";

import {
  type AutoRouterTelemetry,
  evaluateDeterministicAutoRoute,
  validateAutoRouterTelemetry,
} from "./autoModelRouter.ts";

function makeTelemetry(
  overrides: Partial<{
    quota: Partial<AutoRouterTelemetry["quota"]>;
    thread: Partial<AutoRouterTelemetry["thread"]>;
    policy: Partial<AutoRouterTelemetry["policy"]>;
    history: Partial<AutoRouterTelemetry["history"]>;
  }> = {},
): AutoRouterTelemetry {
  return {
    schemaVersion: 1,
    clock: {
      nowMs: 1_700_000_000_000,
      resetDeltaSec: { session: 7_200, weekly: 345_600 },
    },
    quota: {
      sessionRemainingPct: 70,
      weeklyRemainingPct: 70,
      sessionFloorPct: 50,
      weeklyFloorPct: 50,
      surplusPctSession: 20,
      surplusPctWeekly: 20,
      deficitPctSession: 0,
      deficitPctWeekly: 0,
      safeTodayPct: 25,
      burnVelocityPctPerHr5m: 0.5,
      burnVelocityPctPerHr1h: 0.5,
      burnState: "OK",
      constrainingPool: "weekly",
      ...overrides.quota,
    },
    thread: {
      contextTokensEst: 8_000,
      promptLengthTokensEst: 250,
      complexityBucket: 5,
      taskClass: "complex",
      signals: {
        hasEdit: true,
        isQuestion: false,
        isFollowUp: false,
        debug: false,
        multiFileHint: true,
      },
      ...overrides.thread,
    },
    policy: {
      autoAllowed: true,
      effortCeiling: "max",
      allowedCandidates: [
        { alias: "c0", tier: "cheap", costRank: 1, qualityPrior: 0.5, warn: false },
        { alias: "c1", tier: "mid", costRank: 2, qualityPrior: 0.78, warn: false },
        { alias: "c2", tier: "frontier", costRank: 3, qualityPrior: 0.95, warn: false },
      ],
      blockedCount: 0,
      ...overrides.policy,
    },
    history: {
      lastTier: null,
      lastEffort: null,
      dwellTurns: 0,
      ...overrides.history,
    },
  };
}

describe("validateAutoRouterTelemetry", () => {
  it("accepts a valid anonymous allowlisted payload under 1024 bytes", () => {
    const result = validateAutoRouterTelemetry(makeTelemetry());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.byteLength).toBeLessThanOrEqual(1024);
    }
  });

  it("rejects free-text fields, extra keys, real model slugs, and oversized payloads", () => {
    const withPrompt = { ...makeTelemetry(), prompt: "secret user code" };
    expect(validateAutoRouterTelemetry(withPrompt)).toEqual({
      ok: false,
      error: 'Unexpected telemetry field "prompt".',
    });

    const base = makeTelemetry();
    const withNestedPath = {
      ...base,
      thread: { ...base.thread, filePath: "D:/secret/client.ts" },
    };
    expect(validateAutoRouterTelemetry(withNestedPath).ok).toBe(false);

    const withCandidateSlug = {
      ...base,
      policy: {
        ...base.policy,
        allowedCandidates: [
          {
            alias: "claude-opus-4-7",
            tier: "frontier",
            costRank: 3,
            qualityPrior: 0.9,
            warn: false,
          },
        ],
      },
    };
    expect(validateAutoRouterTelemetry(withCandidateSlug).ok).toBe(false);

    const withCandidateExtra = {
      ...base,
      policy: {
        ...base.policy,
        allowedCandidates: [
          {
            alias: "c0",
            tier: "cheap",
            costRank: 1,
            qualityPrior: 0.5,
            warn: false,
            apiKey: "sk-x",
          },
        ],
      },
    };
    expect(validateAutoRouterTelemetry(withCandidateExtra).ok).toBe(false);

    const oversized = {
      ...base,
      policy: {
        ...base.policy,
        allowedCandidates: Array.from({ length: 16 }, (_, index) => ({
          alias: `c${index}`,
          tier: "mid" as const,
          costRank: index,
          qualityPrior: 0.5,
          warn: false,
        })),
      },
    };
    const overResult = validateAutoRouterTelemetry(oversized);
    expect(overResult.ok).toBe(false);
    if (!overResult.ok) {
      expect(overResult.error).toContain("exceeds 1024 bytes");
    }
  });
});

describe("evaluateDeterministicAutoRoute", () => {
  it("upgrades complex turns when ahead on surplus and burnState is OK", () => {
    const decision = evaluateDeterministicAutoRoute(
      makeTelemetry({
        quota: { surplusPctWeekly: 18, burnState: "OK", constrainingPool: "weekly" },
        thread: { taskClass: "complex" },
        policy: { effortCeiling: "medium" },
      }),
    );
    expect(decision).toEqual({
      candidateAlias: "c2",
      effort: "medium", // clamped to ceiling
      reasonCode: "SURPLUS_UPGRADE",
      confidence: 0.88,
      ttlTurns: 1,
      needsJudge: false,
    });
  });

  it("downgrades routine hard and complex effort-first on deficit and FAST/CRITICAL burn", () => {
    const routineDeficit = evaluateDeterministicAutoRoute(
      makeTelemetry({
        quota: { surplusPctWeekly: -12, burnState: "OK", constrainingPool: "weekly" },
        thread: { taskClass: "routine" },
      }),
    );
    expect(routineDeficit).toMatchObject({
      candidateAlias: "c0",
      effort: "low",
      reasonCode: "DEFICIT_DOWNGRADE",
      needsJudge: false,
    });

    // FAST burn overrides positive surplus!
    const complexFastBurn = evaluateDeterministicAutoRoute(
      makeTelemetry({
        quota: { surplusPctWeekly: 25, burnState: "FAST", constrainingPool: "weekly" },
        thread: { taskClass: "complex" },
        history: { lastTier: "frontier", lastEffort: "max", dwellTurns: 0 },
      }),
    );
    expect(complexFastBurn).toMatchObject({
      candidateAlias: "c1", // keeps mid quality floor instead of dropping to cheap c0
      effort: "high",
      reasonCode: "FAST_BURN_DOWNGRADE",
      needsJudge: false,
    });
  });

  it("preserves warm cache via effort-only downgrade when context >= 25k and non-CRITICAL", () => {
    const preserved = evaluateDeterministicAutoRoute(
      makeTelemetry({
        quota: { surplusPctWeekly: -12, burnState: "FAST", constrainingPool: "weekly" },
        thread: { contextTokensEst: 42_000, taskClass: "complex" },
        history: { lastTier: "frontier", lastEffort: "high", dwellTurns: 1 },
      }),
    );
    expect(preserved).toEqual({
      candidateAlias: "c2",
      effort: "medium",
      reasonCode: "WARM_CACHE_PRESERVED",
      confidence: 0.9,
      ttlTurns: 1,
      needsJudge: false,
      cachePreserved: true,
    });

    // CRITICAL burn bypasses cache preservation.
    const critical = evaluateDeterministicAutoRoute(
      makeTelemetry({
        quota: { surplusPctWeekly: -12, burnState: "CRITICAL", constrainingPool: "weekly" },
        thread: { contextTokensEst: 42_000, taskClass: "complex" },
        history: { lastTier: "frontier", lastEffort: "high", dwellTurns: 1 },
      }),
    );
    expect(critical?.candidateAlias).toBe("c1");
    expect(critical?.reasonCode).toBe("FAST_BURN_DOWNGRADE");
    expect(critical?.cachePreserved).toBeUndefined();

    // After compaction or dwell >= 3 with break-even savings, switching is allowed.
    const afterCompact = evaluateDeterministicAutoRoute(
      makeTelemetry({
        quota: { surplusPctWeekly: -12, burnState: "OK", constrainingPool: "weekly" },
        thread: { contextTokensEst: 42_000, taskClass: "complex" },
        history: { lastTier: "frontier", lastEffort: "high", dwellTurns: 1 },
      }),
      { afterCompaction: true },
    );
    expect(afterCompact?.candidateAlias).toBe("c1");
    expect(afterCompact?.reasonCode).toBe("DEFICIT_DOWNGRADE");
  });

  it("flags ambiguous steady-band turns with >= 2 tiers for judge and breaks ties deterministically", () => {
    const ambiguous = evaluateDeterministicAutoRoute(
      makeTelemetry({
        quota: { surplusPctWeekly: 2, burnState: "OK", constrainingPool: "weekly" },
        thread: { taskClass: "ambiguous" },
      }),
    );
    expect(ambiguous?.needsJudge).toBe(true);
    expect(ambiguous?.confidence).toBeLessThan(0.85);
    expect(ambiguous?.reasonCode).toBe("AMBIGUOUS_JUDGE");

    // Tied mid candidates break ties lexicographically by alias.
    const tied = makeTelemetry({
      quota: { surplusPctWeekly: 2, burnState: "OK", constrainingPool: "weekly" },
      thread: { taskClass: "complex" },
      policy: {
        allowedCandidates: [
          { alias: "c2", tier: "mid", costRank: 2, qualityPrior: 0.75, warn: false },
          { alias: "c1", tier: "mid", costRank: 2, qualityPrior: 0.75, warn: false },
        ],
      },
    });
    const first = evaluateDeterministicAutoRoute(tied);
    const second = evaluateDeterministicAutoRoute(tied);
    expect(first).toEqual(second);
    expect(first?.candidateAlias).toBe("c1");
    expect(first?.needsJudge).toBe(false); // only 1 distinct tier
  });

  it("fails closed when autoAllowed is false or all candidates are filtered out", () => {
    expect(
      evaluateDeterministicAutoRoute(makeTelemetry({ policy: { autoAllowed: false } })),
    ).toBeNull();
    expect(
      evaluateDeterministicAutoRoute(makeTelemetry(), {
        blockedAliases: new Set(["c0"]),
        exhaustedAliases: new Set(["c1"]),
        unavailableAliases: new Set(["c2"]),
      }),
    ).toBeNull();
  });
});
