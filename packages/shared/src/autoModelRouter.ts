/**
 * Pure Stage-A deterministic per-turn model + effort router, warm-cache
 * thrashing guard, and strict anonymous telemetry allowlist fence.
 */

import * as Schema from "effect/Schema";

export const AUTO_ROUTER_TELEMETRY_MAX_BYTES = 1024;
export const WARM_CACHE_CONTEXT_THRESHOLD_TOKENS = 25_000;
export const WARM_CACHE_MIN_DWELL_TURNS = 3;
export const DEFAULT_UP_SURPLUS_THRESHOLD_PCT = 10;
export const DEFAULT_DOWN_SURPLUS_THRESHOLD_PCT = 5;
export const DEFAULT_DETERMINISTIC_CONFIDENCE_THRESHOLD = 0.85;

const CANDIDATE_ALIAS_PATTERN = /^c[0-9]{1,2}$/;

const EffortSchema = Schema.Literals(["low", "medium", "high", "max"]);
const BurnStateSchema = Schema.Literals(["OK", "SLOW", "FAST", "CRITICAL"]);
const PoolSchema = Schema.Literals(["session", "weekly"]);
const TaskClassSchema = Schema.Literals(["routine", "complex", "ambiguous", "trivial"]);
const TierSchema = Schema.Literals(["cheap", "mid", "frontier"]);

const CandidateAliasSchema = Schema.String.check(Schema.isPattern(CANDIDATE_ALIAS_PATTERN));

export const AutoRouterCandidateSchema = Schema.Struct({
  alias: CandidateAliasSchema,
  tier: TierSchema,
  costRank: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  qualityPrior: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  warn: Schema.Boolean,
});
export type AutoRouterCandidate = typeof AutoRouterCandidateSchema.Type;

export const AutoRouterTelemetrySchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  clock: Schema.Struct({
    nowMs: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    resetDeltaSec: Schema.Struct({
      session: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
      weekly: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  }),
  quota: Schema.Struct({
    sessionRemainingPct: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    weeklyRemainingPct: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    sessionFloorPct: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    weeklyFloorPct: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    surplusPctSession: Schema.Finite.check(Schema.isBetween({ minimum: -100, maximum: 100 })),
    surplusPctWeekly: Schema.Finite.check(Schema.isBetween({ minimum: -100, maximum: 100 })),
    deficitPctSession: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    deficitPctWeekly: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    safeTodayPct: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    burnVelocityPctPerHr5m: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    burnVelocityPctPerHr1h: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    burnState: BurnStateSchema,
    constrainingPool: PoolSchema,
  }),
  thread: Schema.Struct({
    contextTokensEst: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    promptLengthTokensEst: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    complexityBucket: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
    taskClass: TaskClassSchema,
    signals: Schema.Struct({
      hasEdit: Schema.Boolean,
      isQuestion: Schema.Boolean,
      isFollowUp: Schema.Boolean,
      debug: Schema.Boolean,
      multiFileHint: Schema.Boolean,
    }),
  }),
  policy: Schema.Struct({
    autoAllowed: Schema.Boolean,
    effortCeiling: EffortSchema,
    allowedCandidates: Schema.Array(AutoRouterCandidateSchema).check(Schema.isMaxLength(16)),
    blockedCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  history: Schema.Struct({
    lastTier: Schema.NullOr(TierSchema),
    lastEffort: Schema.NullOr(EffortSchema),
    dwellTurns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
});
export type AutoRouterTelemetry = typeof AutoRouterTelemetrySchema.Type;

export type AutoRouterEffort = typeof EffortSchema.Type;
export type AutoRouterTier = typeof TierSchema.Type;

export type AutoRouterReasonCode =
  | "SURPLUS_UPGRADE"
  | "DEFICIT_DOWNGRADE"
  | "FAST_BURN_DOWNGRADE"
  | "WARM_CACHE_PRESERVED"
  | "ROUTINE_FAST"
  | "TRIVIAL_FASTPATH"
  | "BAND_DEFAULT"
  | "AMBIGUOUS_JUDGE"
  | "POLICY_FALLBACK"
  | "JUDGE_TIMEOUT_FALLBACK"
  | "JUDGE_ERROR_FALLBACK"
  | "LOW_CONFIDENCE_FALLBACK"
  | "MANUAL_PIN";

export interface AutoRouterDecision {
  readonly candidateAlias: string;
  readonly effort: AutoRouterEffort;
  readonly reasonCode: AutoRouterReasonCode;
  readonly confidence: number;
  readonly ttlTurns: number;
  readonly needsJudge: boolean;
  readonly cachePreserved?: boolean;
}

export interface AutoRouterOptions {
  readonly blockedAliases?: ReadonlySet<string>;
  readonly exhaustedAliases?: ReadonlySet<string>;
  readonly unavailableAliases?: ReadonlySet<string>;
  readonly upThresholdPct?: number;
  readonly downThresholdPct?: number;
  readonly isWarming?: boolean;
  readonly sampleCount?: number;
  readonly afterCompaction?: boolean;
  readonly switchSavingsExceedBreakEven?: boolean;
}

export type TelemetryValidationResult =
  | { readonly ok: true; readonly value: AutoRouterTelemetry; readonly byteLength: number }
  | { readonly ok: false; readonly error: string };

const ALLOWLIST_SHAPE = {
  schemaVersion: null,
  clock: {
    nowMs: null,
    resetDeltaSec: {
      session: null,
      weekly: null,
    },
  },
  quota: {
    sessionRemainingPct: null,
    weeklyRemainingPct: null,
    sessionFloorPct: null,
    weeklyFloorPct: null,
    surplusPctSession: null,
    surplusPctWeekly: null,
    deficitPctSession: null,
    deficitPctWeekly: null,
    safeTodayPct: null,
    burnVelocityPctPerHr5m: null,
    burnVelocityPctPerHr1h: null,
    burnState: null,
    constrainingPool: null,
  },
  thread: {
    contextTokensEst: null,
    promptLengthTokensEst: null,
    complexityBucket: null,
    taskClass: null,
    signals: {
      hasEdit: null,
      isQuestion: null,
      isFollowUp: null,
      debug: null,
      multiFileHint: null,
    },
  },
  policy: {
    autoAllowed: null,
    effortCeiling: null,
    blockedCount: null,
  },
  history: {
    lastTier: null,
    lastEffort: null,
    dwellTurns: null,
  },
} as const;

const CANDIDATE_ALLOWED_KEYS = new Set(["alias", "tier", "costRank", "qualityPrior", "warn"]);

function assertNoExtraKeys(
  value: unknown,
  shape: Record<string, unknown>,
  path: string,
): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return `${path} must be a plain object.`;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (path === "policy" && key === "allowedCandidates") continue;
    if (!Object.hasOwn(shape, key)) {
      return `Unexpected telemetry field "${path ? `${path}.` : ""}${key}".`;
    }
    const nested = shape[key];
    if (nested !== null) {
      const err = assertNoExtraKeys(
        record[key],
        nested as Record<string, unknown>,
        path ? `${path}.${key}` : key,
      );
      if (err !== null) return err;
    }
  }
  return null;
}

const decodeTelemetry = Schema.decodeUnknownSync(AutoRouterTelemetrySchema);
const utf8Encoder = new TextEncoder();

/**
 * Validates that a telemetry payload strictly conforms to the anonymous
 * allowlist (zero prompt text, code, file paths, secrets, or unknown keys)
 * and fits within `AUTO_ROUTER_TELEMETRY_MAX_BYTES`.
 */
export function validateAutoRouterTelemetry(input: unknown): TelemetryValidationResult {
  const extraKeyError = assertNoExtraKeys(input, ALLOWLIST_SHAPE, "");
  if (extraKeyError !== null) {
    return { ok: false, error: extraKeyError };
  }

  const root = input as { policy?: { allowedCandidates?: unknown } };
  if (Array.isArray(root.policy?.allowedCandidates)) {
    for (let i = 0; i < root.policy.allowedCandidates.length; i += 1) {
      const candidate = root.policy.allowedCandidates[i];
      if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
        return { ok: false, error: `policy.allowedCandidates[${i}] must be a plain object.` };
      }
      for (const key of Object.keys(candidate as Record<string, unknown>)) {
        if (!CANDIDATE_ALLOWED_KEYS.has(key)) {
          return {
            ok: false,
            error: `Unexpected telemetry field "policy.allowedCandidates[${i}].${key}".`,
          };
        }
      }
    }
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return { ok: false, error: "Telemetry payload is not JSON-serializable." };
  }
  const byteLength = utf8Encoder.encode(serialized).byteLength;
  if (byteLength > AUTO_ROUTER_TELEMETRY_MAX_BYTES) {
    return {
      ok: false,
      error: `Telemetry payload exceeds ${AUTO_ROUTER_TELEMETRY_MAX_BYTES} bytes (${byteLength}).`,
    };
  }

  try {
    const value = decodeTelemetry(input);
    return { ok: true, value, byteLength };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid telemetry payload.",
    };
  }
}

const EFFORT_ORDER: readonly AutoRouterEffort[] = ["low", "medium", "high", "max"];
const EFFORT_RANK: Readonly<Record<AutoRouterEffort, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  max: 3,
};

function clampEffort(effort: AutoRouterEffort, ceiling: AutoRouterEffort): AutoRouterEffort {
  return EFFORT_RANK[effort] > EFFORT_RANK[ceiling] ? ceiling : effort;
}

function stepDownEffort(
  effort: AutoRouterEffort,
  ceiling: AutoRouterEffort,
  floor: AutoRouterEffort = "low",
): AutoRouterEffort {
  const clamped = clampEffort(effort, ceiling);
  const rank = Math.max(EFFORT_RANK[floor], EFFORT_RANK[clamped] - 1);
  return EFFORT_ORDER[rank]!;
}

/** Deterministic cheapest-first comparator with warn penalty and lexicographic alias tie-breaker. */
function compareCheapest(a: AutoRouterCandidate, b: AutoRouterCandidate): number {
  if (a.warn !== b.warn) return a.warn ? 1 : -1;
  if (a.costRank !== b.costRank) return a.costRank - b.costRank;
  if (a.qualityPrior !== b.qualityPrior) return b.qualityPrior - a.qualityPrior;
  return a.alias.localeCompare(b.alias);
}

/** Deterministic quality-first comparator with warn penalty and lexicographic alias tie-breaker. */
function compareQuality(a: AutoRouterCandidate, b: AutoRouterCandidate): number {
  if (a.warn !== b.warn) return a.warn ? 1 : -1;
  if (a.qualityPrior !== b.qualityPrior) return b.qualityPrior - a.qualityPrior;
  if (a.costRank !== b.costRank) return a.costRank - b.costRank;
  return a.alias.localeCompare(b.alias);
}

function pickByTier(
  candidates: readonly AutoRouterCandidate[],
  tier: AutoRouterTier,
  prefer: "cheapest" | "quality",
): AutoRouterCandidate | undefined {
  const matching = candidates.filter((candidate) => candidate.tier === tier);
  if (matching.length === 0) return undefined;
  return [...matching].sort(prefer === "quality" ? compareQuality : compareCheapest)[0];
}

function pickMidOrDefault(candidates: readonly AutoRouterCandidate[]): AutoRouterCandidate {
  return (
    pickByTier(candidates, "mid", "quality") ??
    pickByTier(candidates, "frontier", "cheapest") ??
    [...candidates].sort(compareCheapest)[0]!
  );
}

function pickQualityFloorForComplex(
  candidates: readonly AutoRouterCandidate[],
): AutoRouterCandidate {
  // Never drop complex turns to the cheapest tier solely on deficit when a mid/frontier exists.
  return (
    pickByTier(candidates, "mid", "cheapest") ??
    pickByTier(candidates, "frontier", "cheapest") ??
    [...candidates].sort(compareQuality)[0]!
  );
}

/**
 * Pure Stage-A deterministic router (0-2 ms, zero I/O).
 * Returns `null` when policy is closed or no viable candidate survives filtering.
 */
export function evaluateDeterministicAutoRoute(
  telemetry: AutoRouterTelemetry,
  options: AutoRouterOptions = {},
): AutoRouterDecision | null {
  if (!telemetry.policy.autoAllowed) return null;

  const blocked = options.blockedAliases;
  const exhausted = options.exhaustedAliases;
  const unavailable = options.unavailableAliases;

  const viable = telemetry.policy.allowedCandidates.filter(
    (candidate) =>
      !blocked?.has(candidate.alias) &&
      !exhausted?.has(candidate.alias) &&
      !unavailable?.has(candidate.alias),
  );
  if (viable.length === 0) return null;

  const ceiling = telemetry.policy.effortCeiling;
  const upThreshold = options.upThresholdPct ?? DEFAULT_UP_SURPLUS_THRESHOLD_PCT;
  const downThreshold = options.downThresholdPct ?? DEFAULT_DOWN_SURPLUS_THRESHOLD_PCT;
  const isWarming =
    options.isWarming === true || (options.sampleCount !== undefined && options.sampleCount < 3);

  const cheapest = [...viable].sort(compareCheapest)[0]!;
  const best = [...viable].sort(compareQuality)[0]!;
  const midDefault = pickMidOrDefault(viable);
  const distinctTiers = new Set(viable.map((candidate) => candidate.tier)).size;

  const { taskClass } = telemetry.thread;
  const { burnState, constrainingPool, surplusPctSession, surplusPctWeekly } = telemetry.quota;
  const surplusPct = constrainingPool === "session" ? surplusPctSession : surplusPctWeekly;
  const isFastOrCriticalBurn = burnState === "FAST" || burnState === "CRITICAL";

  const { lastTier, lastEffort, dwellTurns } = telemetry.history;
  const warmCandidate = lastTier !== null ? pickByTier(viable, lastTier, "cheapest") : undefined;
  const shouldPreserveWarmCache =
    telemetry.thread.contextTokensEst >= WARM_CACHE_CONTEXT_THRESHOLD_TOKENS &&
    warmCandidate !== undefined &&
    burnState !== "CRITICAL" &&
    !options.afterCompaction &&
    (dwellTurns < WARM_CACHE_MIN_DWELL_TURNS || !options.switchSavingsExceedBreakEven);

  // Single viable candidate short-circuits judge immediately.
  if (viable.length === 1) {
    const baseEffort: AutoRouterEffort =
      taskClass === "trivial" || taskClass === "routine"
        ? "low"
        : isFastOrCriticalBurn || surplusPct < -downThreshold
          ? stepDownEffort(lastEffort ?? "medium", ceiling)
          : "medium";
    return {
      candidateAlias: viable[0]!.alias,
      effort: clampEffort(baseEffort, ceiling),
      reasonCode: "POLICY_FALLBACK",
      confidence: 1,
      ttlTurns: 1,
      needsJudge: false,
    };
  }

  // Trivial fast-path.
  if (taskClass === "trivial") {
    return {
      candidateAlias: cheapest.alias,
      effort: clampEffort("low", ceiling),
      reasonCode: "TRIVIAL_FASTPATH",
      confidence: 0.95,
      ttlTurns: 1,
      needsJudge: false,
    };
  }

  // Fast/Critical burn overrides surplus.
  if (isFastOrCriticalBurn) {
    if (taskClass === "routine") {
      return {
        candidateAlias: cheapest.alias,
        effort: clampEffort("low", ceiling),
        reasonCode: "FAST_BURN_DOWNGRADE",
        confidence: 0.92,
        ttlTurns: 1,
        needsJudge: false,
      };
    }
    if (shouldPreserveWarmCache && warmCandidate !== undefined) {
      return {
        candidateAlias: warmCandidate.alias,
        effort: stepDownEffort(lastEffort ?? "high", ceiling, "low"),
        reasonCode: "WARM_CACHE_PRESERVED",
        confidence: 0.9,
        ttlTurns: 1,
        needsJudge: false,
        cachePreserved: true,
      };
    }
    const target = pickQualityFloorForComplex(viable);
    return {
      candidateAlias: target.alias,
      effort: stepDownEffort(lastEffort ?? "high", ceiling, "medium"),
      reasonCode: "FAST_BURN_DOWNGRADE",
      confidence: 0.9,
      ttlTurns: 1,
      needsJudge: false,
    };
  }

  // Reset rollover / warming grace: stay deterministic, suppress judge.
  if (isWarming) {
    const target = taskClass === "routine" ? cheapest : midDefault;
    const effort = clampEffort(taskClass === "routine" ? "low" : "medium", ceiling);
    return {
      candidateAlias: target.alias,
      effort,
      reasonCode: "BAND_DEFAULT",
      confidence: 0.88,
      ttlTurns: 1,
      needsJudge: false,
    };
  }

  // Ahead on surplus: opportunistic upgrade for complex turns only.
  if (surplusPct > upThreshold && burnState === "OK" && taskClass === "complex") {
    if (
      shouldPreserveWarmCache &&
      warmCandidate !== undefined &&
      warmCandidate.alias !== best.alias
    ) {
      return {
        candidateAlias: warmCandidate.alias,
        effort: clampEffort("high", ceiling),
        reasonCode: "WARM_CACHE_PRESERVED",
        confidence: 0.88,
        ttlTurns: 1,
        needsJudge: false,
        cachePreserved: true,
      };
    }
    return {
      candidateAlias: best.alias,
      effort: clampEffort("high", ceiling),
      reasonCode: "SURPLUS_UPGRADE",
      confidence: 0.88,
      ttlTurns: 1,
      needsJudge: false,
    };
  }

  // Behind on deficit: downgrade routine hard, complex effort-first (keeping warm cache or quality floor).
  if (surplusPct < -downThreshold) {
    if (taskClass === "routine") {
      if (
        shouldPreserveWarmCache &&
        warmCandidate !== undefined &&
        warmCandidate.alias !== cheapest.alias
      ) {
        return {
          candidateAlias: warmCandidate.alias,
          effort: clampEffort("low", ceiling),
          reasonCode: "WARM_CACHE_PRESERVED",
          confidence: 0.88,
          ttlTurns: 1,
          needsJudge: false,
          cachePreserved: true,
        };
      }
      return {
        candidateAlias: cheapest.alias,
        effort: clampEffort("low", ceiling),
        reasonCode: "DEFICIT_DOWNGRADE",
        confidence: 0.9,
        ttlTurns: 1,
        needsJudge: false,
      };
    }
    if (shouldPreserveWarmCache && warmCandidate !== undefined) {
      return {
        candidateAlias: warmCandidate.alias,
        effort: stepDownEffort(lastEffort ?? "high", ceiling, "low"),
        reasonCode: "WARM_CACHE_PRESERVED",
        confidence: 0.88,
        ttlTurns: 1,
        needsJudge: false,
        cachePreserved: true,
      };
    }
    const target = pickQualityFloorForComplex(viable);
    return {
      candidateAlias: target.alias,
      effort: stepDownEffort(lastEffort ?? "high", ceiling, "medium"),
      reasonCode: "DEFICIT_DOWNGRADE",
      confidence: 0.86,
      ttlTurns: 1,
      needsJudge: false,
    };
  }

  // Routine turn in steady band.
  if (taskClass === "routine") {
    return {
      candidateAlias: cheapest.alias,
      effort: clampEffort("low", ceiling),
      reasonCode: "ROUTINE_FAST",
      confidence: 0.9,
      ttlTurns: 2,
      needsJudge: false,
    };
  }

  // Ambiguous or steady-band complex with >= 2 viable tiers: request bounded judge.
  const needsJudge = distinctTiers >= 2;
  if (needsJudge) {
    const candidate =
      shouldPreserveWarmCache && warmCandidate !== undefined ? warmCandidate : midDefault;
    return {
      candidateAlias: candidate.alias,
      effort: clampEffort("medium", ceiling),
      reasonCode: "AMBIGUOUS_JUDGE",
      confidence: 0.6,
      ttlTurns: 1,
      needsJudge: true,
      ...(shouldPreserveWarmCache && warmCandidate !== undefined ? { cachePreserved: true } : {}),
    };
  }

  return {
    candidateAlias: midDefault.alias,
    effort: clampEffort("medium", ceiling),
    reasonCode: "BAND_DEFAULT",
    confidence: 0.88,
    ttlTurns: 2,
    needsJudge: false,
  };
}
