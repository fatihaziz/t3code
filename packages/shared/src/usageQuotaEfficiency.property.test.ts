// @effect-diagnostics globalDate:off -- Property tests verify deterministic UTC timestamps across quota window boundaries.
import type {
  EnvironmentId,
  QuotaTokenEfficiencyUnavailableReason,
  UsageProviderKind,
  UsageQuotaHistory,
  UsageQuotaWindowEfficiency,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  formatQuotaTokenEfficiencyDisplay,
  QUOTA_TOKEN_EFFICIENCY_ESTIMATE_LABEL,
  QUOTA_TOKEN_EFFICIENCY_TOOLTIP,
  QUOTA_TOKEN_EFFICIENCY_UNAVAILABLE_LABEL,
} from "./usageLimitsCopy.ts";
import {
  computeQuotaTokenEfficiency,
  doesQuotaWindowMatchModel,
  formatQuotaTokensPerPercent,
  QUOTA_MIN_PERCENT_USED,
  resolveQuotaWindowBounds,
  selectWindowTokenEfficiencies,
  type QuotaTokenRecordInput,
  type QuotaWindowScope,
  type ResolveQuotaWindowBoundsInput,
} from "./usageQuotaEfficiency.ts";

const PROPERTY_SEED = 0x51a72026;
const SAFETY_TRIALS = 500;
const LOW_PERCENT_TRIALS = 400;
const ISOLATION_TRIALS = 400;
const BOUNDARY_TRIALS = 300;
const SCALE_TRIALS = 400;

const PROVIDERS: readonly UsageProviderKind[] = [
  "claude",
  "codex",
  "antigravity",
  "cursor",
  "opencode",
  "muse",
];

const UNAVAILABLE_REASONS: ReadonlySet<QuotaTokenEfficiencyUnavailableReason> = new Set([
  "below_min_percent",
  "window_unknown",
  "incomplete_history",
  "tokens_missing",
  "account_mismatch",
  "usage_outside_t3",
]);

function createSeededRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    float: next,
    int(minInclusive: number, maxInclusive: number): number {
      return minInclusive + Math.floor(next() * (maxInclusive - minInclusive + 1));
    },
    bool(probabilityTrue = 0.5): boolean {
      return next() < probabilityTrue;
    },
    pick<T>(items: readonly T[]): T {
      return items[this.int(0, items.length - 1)]!;
    },
  };
}

function isoFromMs(ms: number): string {
  const made = DateTime.make(ms);
  if (made._tag !== "Some") {
    throw new Error(`Invalid epoch ms: ${ms}`);
  }
  return DateTime.formatIso(made.value);
}

function scopeForDriverAndWindow(
  driver: string,
  provider: UsageProviderKind,
  windowId: string,
): QuotaWindowScope {
  return { driver, provider, windowId };
}

function sampleModelForScope(
  rng: ReturnType<typeof createSeededRng>,
  scope: QuotaWindowScope,
  matching: boolean,
): { readonly provider: UsageProviderKind; readonly model: string; readonly rateModel?: string } {
  if (!matching && rng.bool(0.45)) {
    const otherProvider = rng.pick(PROVIDERS.filter((p) => p !== scope.provider));
    return { provider: otherProvider, model: "claude-sonnet-4-5" };
  }
  switch (scope.driver) {
    case "claudeAgent": {
      if (scope.windowId.startsWith("seven_day_")) {
        const token = scope.windowId.slice("seven_day_".length);
        if (matching) {
          return { provider: scope.provider, model: `claude-${token}-4-6` };
        }
        const other = token === "sonnet" ? "opus" : "sonnet";
        return { provider: scope.provider, model: `claude-${other}-4-6` };
      }
      return {
        provider: matching
          ? scope.provider
          : rng.pick(PROVIDERS.filter((p) => p !== scope.provider)),
        model: "claude-sonnet-4-6",
      };
    }
    case "cursor": {
      if (scope.windowId === "autoPercentUsed") {
        return {
          provider: scope.provider,
          model: matching ? rng.pick(["auto", "composer-1.5", "grok-code"]) : "claude-4.5-sonnet",
        };
      }
      if (scope.windowId === "apiPercentUsed") {
        return {
          provider: scope.provider,
          model: matching ? "claude-4.5-sonnet" : rng.pick(["auto", "default", "composer-2"]),
        };
      }
      return {
        provider: matching
          ? scope.provider
          : rng.pick(PROVIDERS.filter((p) => p !== scope.provider)),
        model: "gpt-5.4",
      };
    }
    case "antigravity": {
      if (scope.windowId.startsWith("gemini-")) {
        return {
          provider: scope.provider,
          model: matching ? "google/gemini-2.5-pro" : "anthropic/claude-sonnet-4-5",
        };
      }
      if (scope.windowId.startsWith("3p-")) {
        return {
          provider: scope.provider,
          model: matching ? rng.pick(["claude-sonnet-4-5", "openai/gpt-5.4"]) : "gemini-2.5-flash",
        };
      }
      return {
        provider: matching
          ? scope.provider
          : rng.pick(PROVIDERS.filter((p) => p !== scope.provider)),
        model: "gemini-2.5-pro",
      };
    }
    case "opencode": {
      if (scope.windowId.startsWith("go_")) {
        return matching
          ? rng.bool(0.5)
            ? { provider: scope.provider, model: "opencode-go/kimi-k2.5" }
            : { provider: scope.provider, model: "kimi-k2.5", rateModel: "opencode_go/kimi-k2.5" }
          : { provider: scope.provider, model: "anthropic/claude-sonnet-4-5" };
      }
      return {
        provider: matching
          ? scope.provider
          : rng.pick(PROVIDERS.filter((p) => p !== scope.provider)),
        model: "anthropic/claude-sonnet-4-5",
      };
    }
    default: {
      return {
        provider: matching
          ? scope.provider
          : rng.pick(PROVIDERS.filter((p) => p !== scope.provider)),
        model: "gpt-5.4",
      };
    }
  }
}

const SCOPES: readonly QuotaWindowScope[] = [
  scopeForDriverAndWindow("claudeAgent", "claude", "five_hour"),
  scopeForDriverAndWindow("claudeAgent", "claude", "seven_day"),
  scopeForDriverAndWindow("claudeAgent", "claude", "seven_day_sonnet"),
  scopeForDriverAndWindow("codex", "codex", "session"),
  scopeForDriverAndWindow("codex", "codex", "weekly"),
  scopeForDriverAndWindow("cursor", "cursor", "autoPercentUsed"),
  scopeForDriverAndWindow("cursor", "cursor", "apiPercentUsed"),
  scopeForDriverAndWindow("antigravity", "antigravity", "gemini-pro"),
  scopeForDriverAndWindow("antigravity", "antigravity", "3p-claude"),
  scopeForDriverAndWindow("opencode", "opencode", "go_5h"),
  scopeForDriverAndWindow("opencode", "opencode", "go_weekly"),
];

describe(`usageQuotaEfficiency generative properties (seed=0x${PROPERTY_SEED.toString(16)})`, () => {
  it(`never emits NaN, Infinity, negative numbers, or 0 estimates across ${SAFETY_TRIALS} randomized inputs`, () => {
    const rng = createSeededRng(PROPERTY_SEED);
    const baseMs = Date.UTC(2026, 7, 1, 0, 0, 0);

    for (let trial = 0; trial < SAFETY_TRIALS; trial += 1) {
      const scope = rng.pick(SCOPES);
      const durationMins = rng.pick([
        undefined,
        null,
        -60,
        0,
        NaN,
        300,
        10_080,
        rng.int(1, 20_160),
      ]);
      const resetMs = baseMs + rng.int(1, 30) * 3_600_000;
      const resetsAt = rng.pick([
        undefined,
        null,
        "invalid-iso",
        isoFromMs(resetMs),
        isoFromMs(resetMs),
      ]);
      const mode = rng.bool(0.5) ? "current" : "cycle";
      const validDuration =
        typeof durationMins === "number" && Number.isFinite(durationMins) && durationMins > 0
          ? durationMins
          : 300;
      const bounds: ResolveQuotaWindowBoundsInput =
        mode === "current"
          ? {
              mode: "current",
              resetsAt,
              windowDurationMins: durationMins,
              nowMs: rng.pick([
                NaN,
                resetMs - validDuration * 60_000 - 1_000,
                resetMs - rng.int(1, validDuration * 60_000 - 1),
                resetMs + rng.int(0, 3_600_000),
              ]),
            }
          : {
              mode: "cycle",
              resetsAt,
              windowDurationMins: durationMins,
              closedAt: rng.pick([
                null,
                "bad",
                isoFromMs(resetMs - rng.int(1, 10_000)),
                isoFromMs(resetMs),
              ]),
              completeness: rng.pick(["complete", "partial"]),
            };

      const usedPercent = rng.pick([
        undefined,
        null,
        NaN,
        Infinity,
        -10,
        0,
        0.5,
        0.9999,
        1,
        rng.float() * 99 + 1,
        100,
        125,
      ]);

      const recordCount = rng.int(0, 12);
      const records: QuotaTokenRecordInput[] = [];
      for (let i = 0; i < recordCount; i += 1) {
        const sample = sampleModelForScope(rng, scope, rng.bool(0.65));
        records.push({
          ...sample,
          timestampMs: resetMs - rng.int(0, validDuration * 60_000 + 120_000),
          tokens: rng.pick([0, -100, NaN, Infinity, 50, 25_000, 1_800_000, rng.int(1, 50_000_000)]),
          accountId: rng.pick([undefined, null, "acct-1", "acct-2"]),
          tokensUnknown: rng.bool(0.1),
        });
      }

      const result = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent,
        accountId: rng.pick([undefined, "acct-1"]),
        accountMismatch: rng.bool(0.08),
        tokenRecordsMissing: rng.bool(0.08),
        hasUnknownTokenRecords: rng.bool(0.08),
        records,
      });

      const display = formatQuotaTokenEfficiencyDisplay(result, "en-US");
      expect(display.tooltip).toBe(QUOTA_TOKEN_EFFICIENCY_TOOLTIP);
      expect(display.tooltip).not.toContain("\u2014");

      if (result.kind === "estimate") {
        expect(Number.isFinite(result.tokensPerPercent)).toBe(true);
        expect(result.tokensPerPercent).toBeGreaterThan(0);
        expect(Number.isFinite(result.tokens)).toBe(true);
        expect(result.tokens).toBeGreaterThan(0);
        expect(Number.isFinite(result.percentUsed)).toBe(true);
        expect(result.percentUsed).toBeGreaterThanOrEqual(QUOTA_MIN_PERCENT_USED);
        expect(result.percentUsed).toBeLessThanOrEqual(100);
        expect(result.tokensPerPercent).toBe(result.tokens / result.percentUsed);

        const startMs = Date.parse(result.windowStart);
        const endMs = Date.parse(result.windowEnd);
        expect(Number.isFinite(startMs)).toBe(true);
        expect(Number.isFinite(endMs)).toBe(true);
        expect(startMs).toBeLessThan(endMs);

        const formatted = formatQuotaTokensPerPercent(result.tokensPerPercent, "en-US");
        expect(formatted).not.toBeNull();
        expect(formatted?.text).not.toContain("NaN");
        expect(formatted?.text).not.toContain("Infinity");
        expect(formatted?.text).not.toContain("-");
        expect(formatted?.text).not.toMatch(/^~0[MK]\b/);

        expect(display.kind).toBe("estimate");
        if (display.kind === "estimate") {
          expect(display.label).toBe(QUOTA_TOKEN_EFFICIENCY_ESTIMATE_LABEL);
          expect(display.text).not.toContain("\u2014");
          expect(display.text).not.toContain("NaN");
          expect(display.text).not.toContain("Infinity");
        }
      } else {
        expect(UNAVAILABLE_REASONS.has(result.reason)).toBe(true);
        expect(display.kind).toBe("unavailable");
        if (display.kind === "unavailable") {
          expect(display.label).toBe(QUOTA_TOKEN_EFFICIENCY_UNAVAILABLE_LABEL);
          expect(display.reasonText.length).toBeGreaterThan(0);
          expect(display.reasonText).not.toContain("\u2014");
        }
      }
    }
  });

  it(`enforces < 1 pp -> below_min_percent, absent window duration -> window_unknown, incomplete cycle -> incomplete_history, and 0 tokens -> usage_outside_t3 across ${LOW_PERCENT_TRIALS} trials`, () => {
    const rng = createSeededRng(PROPERTY_SEED + 1);
    const resetMs = Date.UTC(2026, 8, 10, 18, 0, 0);

    for (let trial = 0; trial < LOW_PERCENT_TRIALS; trial += 1) {
      const scope = rng.pick(SCOPES);
      const durationMins =
        scope.windowId.includes("seven_day") || scope.windowId.includes("weekly") ? 10_080 : 300;
      const startMs = resetMs - durationMins * 60_000;
      const validSample = sampleModelForScope(rng, scope, true);
      const validRecord: QuotaTokenRecordInput = {
        ...validSample,
        timestampMs: startMs + 60_000,
        tokens: rng.int(10_000, 5_000_000),
        accountId: "acct-primary",
      };

      const subOnePercent = rng.pick([
        null,
        undefined,
        NaN,
        Infinity,
        -5,
        0,
        0.001,
        0.5,
        0.99999,
        rng.float() * 0.999,
      ]);

      const belowMin = computeQuotaTokenEfficiency({
        scope,
        bounds: {
          mode: "current",
          resetsAt: isoFromMs(resetMs),
          windowDurationMins: durationMins,
          nowMs: resetMs - 30_000,
        },
        usedPercent: subOnePercent,
        accountId: "acct-primary",
        records: [validRecord],
      });
      expect(belowMin).toEqual({ kind: "unavailable", reason: "below_min_percent" });

      // Missing/invalid window duration or resetsAt MUST yield window_unknown (never guessed).
      const missingWindow = computeQuotaTokenEfficiency({
        scope,
        bounds: rng.bool(0.5)
          ? {
              mode: "current",
              resetsAt: isoFromMs(resetMs),
              windowDurationMins: rng.pick([null, undefined, 0, -300]),
              nowMs: resetMs - 30_000,
            }
          : {
              mode: "current",
              resetsAt: null,
              windowDurationMins: durationMins,
              nowMs: resetMs - 30_000,
            },
        usedPercent: 25,
        accountId: "acct-primary",
        records: [validRecord],
      });
      expect(missingWindow).toEqual({ kind: "unavailable", reason: "window_unknown" });

      // Incomplete or unclosed cycle history MUST yield incomplete_history.
      const incompleteCycle = computeQuotaTokenEfficiency({
        scope,
        bounds: rng.bool(0.5)
          ? {
              mode: "cycle",
              resetsAt: isoFromMs(resetMs),
              windowDurationMins: durationMins,
              closedAt: isoFromMs(resetMs),
              completeness: "partial",
            }
          : {
              mode: "cycle",
              resetsAt: isoFromMs(resetMs),
              windowDurationMins: durationMins,
              closedAt: null,
              completeness: "complete",
            },
        usedPercent: 40,
        accountId: "acct-primary",
        records: [validRecord],
      });
      expect(incompleteCycle).toEqual({ kind: "unavailable", reason: "incomplete_history" });

      // 0 T3-recorded tokens while usedPercent >= 1 MUST report usage_outside_t3.
      const zeroTokens = computeQuotaTokenEfficiency({
        scope,
        bounds: {
          mode: "current",
          resetsAt: isoFromMs(resetMs),
          windowDurationMins: durationMins,
          nowMs: resetMs - 30_000,
        },
        usedPercent: rng.int(1, 100),
        accountId: "acct-primary",
        records: [{ ...validRecord, tokens: 0 }],
      });
      expect(zeroTokens).toEqual({ kind: "unavailable", reason: "usage_outside_t3" });
      const zeroDisplay = formatQuotaTokenEfficiencyDisplay(zeroTokens, "en-US");
      expect(zeroDisplay.kind).toBe("unavailable");
      if (zeroDisplay.kind === "unavailable") {
        expect(zeroDisplay.reasonText).toBe("Usage outside T3 likely");
      }

      // Unknown token records in-window or missing-records flags MUST yield tokens_missing even alongside known records.
      const unknownTokens = computeQuotaTokenEfficiency({
        scope,
        bounds: {
          mode: "current",
          resetsAt: isoFromMs(resetMs),
          windowDurationMins: durationMins,
          nowMs: resetMs - 30_000,
        },
        usedPercent: 25,
        accountId: "acct-primary",
        hasUnknownTokenRecords: rng.bool(0.35),
        tokenRecordsMissing: false,
        records: [validRecord, { ...validRecord, tokens: 0, tokensUnknown: true }],
      });
      expect(unknownTokens).toEqual({ kind: "unavailable", reason: "tokens_missing" });
    }
  });

  it(`strictly isolates tokens by accountId, provider, and window model scope across ${ISOLATION_TRIALS} trials`, () => {
    const rng = createSeededRng(PROPERTY_SEED + 2);
    const resetMs = Date.UTC(2026, 8, 15, 20, 0, 0);

    for (let trial = 0; trial < ISOLATION_TRIALS; trial += 1) {
      const scope = rng.pick(SCOPES);
      const durationMins = 300;
      const startMs = resetMs - durationMins * 60_000;
      const nowMs = startMs + 2 * 3_600_000;
      const usedPercent = rng.int(1, 100);

      const targetCount = rng.int(1, 5);
      const targetRecords: QuotaTokenRecordInput[] = [];
      for (let i = 0; i < targetCount; i += 1) {
        const sample = sampleModelForScope(rng, scope, true);
        expect(
          doesQuotaWindowMatchModel(scope, sample.provider, sample.model, sample.rateModel),
        ).toBe(true);
        targetRecords.push({
          ...sample,
          timestampMs: startMs + rng.int(0, nowMs - startMs - 1),
          tokens: rng.int(100, 2_000_000),
          accountId: "acct-alpha",
        });
      }

      const noiseRecords: QuotaTokenRecordInput[] = [];
      const noiseCount = rng.int(2, 10);
      for (let i = 0; i < noiseCount; i += 1) {
        const mode = rng.int(0, 3);
        if (mode === 0) {
          // Different account, matching provider & model
          const sample = sampleModelForScope(rng, scope, true);
          noiseRecords.push({
            ...sample,
            timestampMs: startMs + 10_000,
            tokens: rng.int(500_000, 9_000_000),
            accountId: rng.pick(["acct-beta", null]),
            tokensUnknown: rng.bool(0.3),
          });
        } else if (mode === 1) {
          // Different provider
          const otherProvider = rng.pick(PROVIDERS.filter((p) => p !== scope.provider));
          noiseRecords.push({
            provider: otherProvider,
            model: "claude-sonnet-4-6",
            timestampMs: startMs + 10_000,
            tokens: rng.int(500_000, 9_000_000),
            accountId: "acct-alpha",
            tokensUnknown: rng.bool(0.3),
          });
        } else if (mode === 2) {
          // Non-matching model/pool scope for same provider (when scope narrows models)
          const nonMatching = sampleModelForScope(rng, scope, false);
          if (
            !doesQuotaWindowMatchModel(
              scope,
              nonMatching.provider,
              nonMatching.model,
              nonMatching.rateModel,
            )
          ) {
            noiseRecords.push({
              ...nonMatching,
              timestampMs: startMs + 10_000,
              tokens: rng.int(500_000, 9_000_000),
              accountId: "acct-alpha",
              tokensUnknown: rng.bool(0.3),
            });
          }
        } else {
          // Explicit modelIds / providerIds constraint exclusion is tested directly below.
          noiseRecords.push({
            ...sampleModelForScope(rng, scope, true),
            timestampMs: resetMs + 5_000,
            tokens: 9_999_999,
            accountId: "acct-alpha",
            tokensUnknown: true,
          });
        }
      }

      const bounds: ResolveQuotaWindowBoundsInput = {
        mode: "current",
        resetsAt: isoFromMs(resetMs),
        windowDurationMins: durationMins,
        nowMs,
      };
      const clean = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent,
        accountId: "acct-alpha",
        records: targetRecords,
      });
      const mixed = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent,
        accountId: "acct-alpha",
        records: [...noiseRecords, ...targetRecords],
      });
      expect(mixed).toEqual(clean);

      // Account mismatch flag unconditionally prevents cross-account leakage.
      const mismatch = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent,
        accountId: "acct-alpha",
        accountMismatch: true,
        records: targetRecords,
      });
      expect(mismatch).toEqual({ kind: "unavailable", reason: "account_mismatch" });
    }

    // Explicit modelIds/providerIds filtering + selectWindowTokenEfficiencies multi-account isolation.
    const narrowScope: QuotaWindowScope = {
      driver: "openrouter",
      provider: "opencode",
      windowId: "custom_pool",
      modelIds: ["anthropic/claude-opus-4-6"],
      providerIds: ["anthropic"],
    };
    const narrowRes = computeQuotaTokenEfficiency({
      scope: narrowScope,
      bounds: {
        mode: "current",
        resetsAt: isoFromMs(resetMs),
        windowDurationMins: 300,
        nowMs: resetMs - 60_000,
      },
      usedPercent: 10,
      records: [
        {
          provider: "opencode",
          model: "anthropic/claude-opus-4-6",
          timestampMs: resetMs - 120_000,
          tokens: 1_500_000,
        },
        {
          provider: "opencode",
          model: "openai/gpt-5.4",
          timestampMs: resetMs - 120_000,
          tokens: 9_000_000,
        },
      ],
    });
    expect(narrowRes.kind).toBe("estimate");
    if (narrowRes.kind === "estimate") {
      expect(narrowRes.tokens).toBe(1_500_000);
      expect(narrowRes.tokensPerPercent).toBe(150_000);
    }

    const env1 = "env-1" as EnvironmentId;
    const acctAEntry: UsageQuotaWindowEfficiency = {
      sourceKind: "provider",
      scopeTargetKey: "provider:claude-a" as UsageQuotaWindowEfficiency["scopeTargetKey"],
      accountScopeKey: "epoch-a" as UsageQuotaWindowEfficiency["accountScopeKey"],
      driver: "claudeAgent" as UsageQuotaWindowEfficiency["driver"],
      windowId: "five_hour" as UsageQuotaWindowEfficiency["windowId"],
      windowKind: "session",
      windowLabel: "5h Session" as UsageQuotaWindowEfficiency["windowLabel"],
      resetsAt: isoFromMs(resetMs),
      windowDurationMins: 300,
      usedPercent: 20,
      tokenEfficiency: {
        kind: "estimate",
        tokensPerPercent: 1_800_000,
        tokens: 36_000_000,
        percentUsed: 20,
        windowStart: isoFromMs(resetMs - 300 * 60_000),
        windowEnd: isoFromMs(resetMs - 60_000),
      },
    };
    const acctBEntry: UsageQuotaWindowEfficiency = {
      ...acctAEntry,
      scopeTargetKey: "provider:claude-b" as UsageQuotaWindowEfficiency["scopeTargetKey"],
      accountScopeKey: "epoch-b" as UsageQuotaWindowEfficiency["accountScopeKey"],
      tokenEfficiency: { kind: "unavailable", reason: "usage_outside_t3" },
    };
    const history: UsageQuotaHistory = {
      trackingSince: isoFromMs(resetMs - 300 * 60_000),
      capacityStatus: "unavailable",
      generatedAt: isoFromMs(resetMs - 60_000),
      scopes: [],
      cycles: [],
      snapshots: [],
      windowEfficiencies: [acctAEntry, acctBEntry],
    };
    const selected = selectWindowTokenEfficiencies(
      [
        {
          environmentId: env1,
          scopeTargetKey: "provider:claude-a",
          accountLabel: "alice@example.com",
          windowId: "five_hour",
        },
        {
          environmentId: env1,
          scopeTargetKey: "provider:claude-b",
          accountLabel: "bob@example.com",
          windowId: "five_hour",
        },
      ],
      new Map([[env1, { history }]]),
    );
    expect(selected).toHaveLength(2);
    expect(selected[0]?.entry.tokenEfficiency.kind).toBe("estimate");
    expect(selected[1]?.entry.tokenEfficiency).toEqual({
      kind: "unavailable",
      reason: "usage_outside_t3",
    });
  });

  it(`enforces exact half-open [windowStart, windowEnd) boundary inclusivity across ${BOUNDARY_TRIALS} trials`, () => {
    const rng = createSeededRng(PROPERTY_SEED + 3);
    const anchorMs = Date.UTC(2026, 9, 1, 0, 0, 0);

    for (let trial = 0; trial < BOUNDARY_TRIALS; trial += 1) {
      const scope = rng.pick(SCOPES);
      const durationMins = rng.pick([60, 300, 10_080, rng.int(10, 15_000)]);
      const resetMs = anchorMs + rng.int(1, 200) * 60_000;
      const startMs = resetMs - durationMins * 60_000;
      const mode = rng.bool(0.5) ? "current" : "cycle";

      // Cover endMs strictly before resetMs, equal to resetMs, and capped when now/closed > resetMs.
      const candidateEndOffset = rng.int(2, durationMins * 60_000 + 60_000);
      const nowOrClosedMs = startMs + candidateEndOffset;
      const boundsInput: ResolveQuotaWindowBoundsInput =
        mode === "current"
          ? {
              mode: "current",
              resetsAt: isoFromMs(resetMs),
              windowDurationMins: durationMins,
              nowMs: nowOrClosedMs,
            }
          : {
              mode: "cycle",
              resetsAt: isoFromMs(resetMs),
              windowDurationMins: durationMins,
              closedAt: isoFromMs(nowOrClosedMs),
              completeness: "complete",
            };

      const resolvedBounds = resolveQuotaWindowBounds(boundsInput);
      expect(resolvedBounds.ok).toBe(true);
      if (!resolvedBounds.ok) continue;

      const expectedEndMs = Math.min(nowOrClosedMs, resetMs);
      expect(resolvedBounds.windowStartMs).toBe(startMs);
      expect(resolvedBounds.windowEndMs).toBe(expectedEndMs);

      const sample = sampleModelForScope(rng, scope, true);
      const tStart = rng.int(1, 100_000);
      const tMiddle = rng.int(1, 100_000);
      const tBeforeEnd = rng.int(1, 100_000);
      const midOffset = expectedEndMs - startMs > 2 ? rng.int(1, expectedEndMs - startMs - 2) : 0;

      const records: QuotaTokenRecordInput[] = [
        // Just before start: MUST be excluded (even if tokensUnknown).
        { ...sample, timestampMs: startMs - 1, tokens: 777_777, tokensUnknown: true },
        // Exact windowStart: MUST be included.
        { ...sample, timestampMs: startMs, tokens: tStart },
        // Interior timestamp: MUST be included.
        ...(midOffset > 0
          ? [{ ...sample, timestampMs: startMs + midOffset, tokens: tMiddle }]
          : []),
        // Last millisecond inside [start, end): MUST be included.
        { ...sample, timestampMs: expectedEndMs - 1, tokens: tBeforeEnd },
        // Exact windowEnd: MUST be excluded (even if tokensUnknown).
        { ...sample, timestampMs: expectedEndMs, tokens: 888_888, tokensUnknown: true },
        // After windowEnd / resetAt: MUST be excluded.
        { ...sample, timestampMs: Math.max(expectedEndMs, resetMs) + 1, tokens: 999_999 },
      ];

      const expectedTokens = tStart + (midOffset > 0 ? tMiddle : 0) + tBeforeEnd;
      const result = computeQuotaTokenEfficiency({
        scope,
        bounds: boundsInput,
        usedPercent: 20,
        records,
      });
      expect(result.kind).toBe("estimate");
      if (result.kind === "estimate") {
        expect(result.tokens).toBe(expectedTokens);
        expect(result.tokensPerPercent).toBe(expectedTokens / 20);
        expect(result.windowStart).toBe(isoFromMs(startMs));
        expect(result.windowEnd).toBe(isoFromMs(expectedEndMs));
      }
    }
  });

  it(`preserves linear token scaling, joint scale invariance, and chunk/permutation invariance across ${SCALE_TRIALS} trials`, () => {
    const rng = createSeededRng(PROPERTY_SEED + 4);
    const resetMs = Date.UTC(2026, 10, 5, 12, 0, 0);

    for (let trial = 0; trial < SCALE_TRIALS; trial += 1) {
      const scope = rng.pick(SCOPES);
      const durationMins = rng.bool(0.5) ? 300 : 10_080;
      const startMs = resetMs - durationMins * 60_000;
      const nowMs = resetMs - 60_000;
      const bounds: ResolveQuotaWindowBoundsInput = {
        mode: "current",
        resetsAt: isoFromMs(resetMs),
        windowDurationMins: durationMins,
        nowMs,
      };
      const basePercent = rng.int(1, 20);
      const baseScaleFactor = rng.pick([2, 3, 5, 10, 0.5, 0.25]);
      const jointScaleFactor = rng.int(2, Math.max(2, Math.floor(100 / basePercent)));

      const baseCount = rng.int(1, 6);
      const baseRecords: QuotaTokenRecordInput[] = [];
      for (let i = 0; i < baseCount; i += 1) {
        const sample = sampleModelForScope(rng, scope, true);
        baseRecords.push({
          ...sample,
          timestampMs: startMs + rng.int(0, nowMs - startMs - 1),
          tokens: rng.int(1_000, 1_000_000),
          accountId: "acct-scale",
        });
      }

      const baseRes = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent: basePercent,
        accountId: "acct-scale",
        records: baseRecords,
      });
      expect(baseRes.kind).toBe("estimate");
      if (baseRes.kind !== "estimate") continue;

      // 1) Pure token scaling: scaling all qualifying records by k scales tokensPerPercent by k.
      const scaledTokenRes = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent: basePercent,
        accountId: "acct-scale",
        records: baseRecords.map((r) => ({ ...r, tokens: r.tokens * baseScaleFactor })),
      });
      expect(scaledTokenRes.kind).toBe("estimate");
      if (scaledTokenRes.kind === "estimate") {
        expect(scaledTokenRes.tokens).toBeCloseTo(baseRes.tokens * baseScaleFactor, 6);
        expect(scaledTokenRes.tokensPerPercent).toBeCloseTo(
          baseRes.tokensPerPercent * baseScaleFactor,
          6,
        );
      }

      // 2) Joint scaling: scaling both tokens and percentUsed by s keeps tokensPerPercent invariant.
      const jointRes = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent: basePercent * jointScaleFactor,
        accountId: "acct-scale",
        records: baseRecords.map((r) => ({ ...r, tokens: r.tokens * jointScaleFactor })),
      });
      expect(jointRes.kind).toBe("estimate");
      if (jointRes.kind === "estimate") {
        const relErr =
          Math.abs(jointRes.tokensPerPercent - baseRes.tokensPerPercent) / baseRes.tokensPerPercent;
        expect(relErr).toBeLessThan(1e-12);
      }

      // 3) Split + permutation invariance: splitting each record into additive parts & shuffling yields same estimate.
      const splitRecords: QuotaTokenRecordInput[] = [];
      for (const r of baseRecords) {
        const firstPart = Math.floor(r.tokens * 0.4);
        const secondPart = r.tokens - firstPart;
        splitRecords.push({ ...r, tokens: firstPart }, { ...r, tokens: secondPart });
      }
      for (let i = splitRecords.length - 1; i > 0; i -= 1) {
        const j = rng.int(0, i);
        const tmp = splitRecords[i]!;
        splitRecords[i] = splitRecords[j]!;
        splitRecords[j] = tmp;
      }
      const splitRes = computeQuotaTokenEfficiency({
        scope,
        bounds,
        usedPercent: basePercent,
        accountId: "acct-scale",
        records: splitRecords,
      });
      expect(splitRes).toEqual(baseRes);
    }

    // Verify M vs K unit crossover around 0.1M (100_000) and sub-0.1K floor.
    expect(formatQuotaTokensPerPercent(1_800_000, "en-US")?.text).toBe("~1.8M tokens / 1%");
    expect(formatQuotaTokensPerPercent(100_000, "en-US")?.text).toBe("~0.1M tokens / 1%");
    expect(formatQuotaTokensPerPercent(99_950, "en-US")?.text).toBe("~0.1M tokens / 1%");
    expect(formatQuotaTokensPerPercent(99_900, "en-US")?.text).toBe("~99.9K tokens / 1%");
    expect(formatQuotaTokensPerPercent(50_000, "en-US")?.text).toBe("~50K tokens / 1%");
    expect(formatQuotaTokensPerPercent(25, "en-US")?.text).toBe("~<0.1K tokens / 1%");
    expect(formatQuotaTokensPerPercent(0, "en-US")).toBeNull();
    expect(formatQuotaTokensPerPercent(NaN, "en-US")).toBeNull();
    expect(formatQuotaTokensPerPercent(Infinity, "en-US")).toBeNull();
  });
});
