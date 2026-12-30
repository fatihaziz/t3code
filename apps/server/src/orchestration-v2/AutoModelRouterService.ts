import {
  DEFAULT_DETERMINISTIC_CONFIDENCE_THRESHOLD,
  evaluateDeterministicAutoRoute,
  validateAutoRouterTelemetry,
  type AutoRouterDecision,
  type AutoRouterEffort,
  type AutoRouterOptions,
  type AutoRouterTelemetry,
} from "@t3tools/shared/autoModelRouter";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type * as ServerSettingsService from "../serverSettings.ts";
import { callGeminiDecisionText } from "./GeminiDecisionClient.ts";

export const AUTO_ROUTER_JUDGE_TIMEOUT_MS = 375;
export const AUTO_ROUTER_JUDGE_TIMEOUT = Duration.millis(AUTO_ROUTER_JUDGE_TIMEOUT_MS);
export const AUTO_ROUTER_MAX_OVERHEAD_RATIO = 0.01;
export const AUTO_ROUTER_DEFAULT_TURN_DURATION_MS = 60_000;
export const AUTO_ROUTER_CIRCUIT_WINDOW_MS = 60_000;
export const AUTO_ROUTER_CIRCUIT_COOLDOWN_MS = 30_000;
export const AUTO_ROUTER_CONSECUTIVE_FAILURE_THRESHOLD = 2;

const EFFORT_ORDER: readonly AutoRouterEffort[] = ["low", "medium", "high", "max"];
const EFFORT_RANK: Readonly<Record<AutoRouterEffort, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  max: 3,
};

const JudgeAnswerSchema = Schema.Struct({
  type: Schema.Literal("choice"),
  choice: Schema.String,
  confidence: Schema.optionalKey(Schema.Finite),
});

const JudgePayloadSchema = Schema.Struct({
  model: Schema.optionalKey(Schema.String),
  answers: Schema.Struct({
    candidate: JudgeAnswerSchema,
    effort: Schema.optionalKey(JudgeAnswerSchema),
  }),
});

const decodeJudgePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(JudgePayloadSchema));

interface OverheadSample {
  readonly atMs: number;
  readonly judgeMs: number;
  readonly turnMs: number;
}

export interface CircuitBreakerConfig {
  readonly maxOverheadRatio?: number;
  readonly windowMs?: number;
  readonly cooldownMs?: number;
  readonly consecutiveFailureThreshold?: number;
  readonly defaultTurnDurationMs?: number;
}

/**
 * Rolling `<1%` overhead circuit breaker for bounded `$judge` invocations.
 * Opens either when recent judge latency exceeds `maxOverheadRatio` of turn
 * wall time or after `consecutiveFailureThreshold` consecutive failures.
 */
export class AutoModelRouterCircuitBreaker {
  private readonly maxOverheadRatio: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private readonly consecutiveFailureThreshold: number;
  private readonly defaultTurnDurationMs: number;
  private samples: OverheadSample[] = [];
  private consecutiveFailures = 0;
  private openUntilMs = 0;

  constructor(config: CircuitBreakerConfig = {}) {
    this.maxOverheadRatio = config.maxOverheadRatio ?? AUTO_ROUTER_MAX_OVERHEAD_RATIO;
    this.windowMs = config.windowMs ?? AUTO_ROUTER_CIRCUIT_WINDOW_MS;
    this.cooldownMs = config.cooldownMs ?? AUTO_ROUTER_CIRCUIT_COOLDOWN_MS;
    this.consecutiveFailureThreshold =
      config.consecutiveFailureThreshold ?? AUTO_ROUTER_CONSECUTIVE_FAILURE_THRESHOLD;
    this.defaultTurnDurationMs =
      config.defaultTurnDurationMs ?? AUTO_ROUTER_DEFAULT_TURN_DURATION_MS;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    this.samples = this.samples.filter((sample) => sample.atMs >= cutoff);
  }

  isOpen(nowMs: number): boolean {
    this.prune(nowMs);
    if (nowMs < this.openUntilMs) return true;
    const ratio = this.overheadRatio(nowMs);
    if (ratio > this.maxOverheadRatio) {
      this.openUntilMs = nowMs + this.cooldownMs;
      return true;
    }
    return false;
  }

  overheadRatio(nowMs: number): number {
    this.prune(nowMs);
    let judgeTotal = 0;
    let turnTotal = 0;
    for (const sample of this.samples) {
      judgeTotal += sample.judgeMs;
      turnTotal += sample.turnMs;
    }
    return turnTotal <= 0 ? 0 : judgeTotal / turnTotal;
  }

  recordJudgeAttempt(input: {
    readonly nowMs: number;
    readonly judgeMs: number;
    readonly ok: boolean;
    readonly turnDurationMs?: number;
  }): void {
    this.prune(input.nowMs);
    const turnMs = Math.max(1, input.turnDurationMs ?? this.defaultTurnDurationMs);
    this.samples.push({
      atMs: input.nowMs,
      judgeMs: Math.max(0, input.judgeMs),
      turnMs,
    });
    if (input.ok) {
      this.consecutiveFailures = 0;
    } else {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= this.consecutiveFailureThreshold) {
        this.openUntilMs = input.nowMs + this.cooldownMs;
      }
    }
    if (this.overheadRatio(input.nowMs) > this.maxOverheadRatio) {
      this.openUntilMs = input.nowMs + this.cooldownMs;
    }
  }

  recordTurnDuration(nowMs: number, turnDurationMs: number): void {
    if (turnDurationMs <= 0 || !Number.isFinite(turnDurationMs)) return;
    this.prune(nowMs);
    this.samples.push({ atMs: nowMs, judgeMs: 0, turnMs: turnDurationMs });
  }
}

export interface AutoModelRouteRequest {
  readonly telemetry: unknown;
  readonly options?: AutoRouterOptions;
  readonly turnDurationEstimateMs?: number;
  readonly judgeTimeout?: Duration.Duration;
  readonly confidenceThreshold?: number;
}

export interface AutoModelRouteResult {
  readonly decision: AutoRouterDecision | null;
  readonly source: "policy_closed" | "deterministic" | "judge" | "fallback";
  readonly privacyRejected?: string;
  readonly circuitOpen?: boolean;
  readonly judgeInvoked: boolean;
}

function allowedEffortsForCeiling(ceiling: AutoRouterEffort): readonly AutoRouterEffort[] {
  const rank = EFFORT_RANK[ceiling];
  return EFFORT_ORDER.filter((effort) => EFFORT_RANK[effort] <= rank);
}

function clampEffort(effort: AutoRouterEffort, ceiling: AutoRouterEffort): AutoRouterEffort {
  return EFFORT_RANK[effort] > EFFORT_RANK[ceiling] ? ceiling : effort;
}

function buildJudgeQuestions(
  telemetry: AutoRouterTelemetry,
  viableAliases: readonly string[],
): Readonly<Record<string, unknown>> {
  const candidateCriteria: Record<string, string> = {};
  for (const candidate of telemetry.policy.allowedCandidates) {
    if (!viableAliases.includes(candidate.alias)) continue;
    candidateCriteria[candidate.alias] =
      `tier=${candidate.tier}, costRank=${candidate.costRank}, qualityPrior=${candidate.qualityPrior.toFixed(2)}, warn=${candidate.warn}`;
  }
  const effortCriteria: Record<string, string> = {};
  for (const effort of allowedEffortsForCeiling(telemetry.policy.effortCeiling)) {
    effortCriteria[effort] = `Reasoning effort ${effort}.`;
  }
  return {
    candidate: {
      type: "choice",
      instructions:
        "Select the best anonymous candidate alias for this turn given quota surplus/deficit, burn state, task class, and warm cache history.",
      criteria: candidateCriteria,
    },
    effort: {
      type: "choice",
      instructions: "Select the reasoning effort within the allowed ceiling for this turn.",
      criteria: effortCriteria,
    },
  };
}

function viableAliasesFor(
  telemetry: AutoRouterTelemetry,
  options: AutoRouterOptions,
): readonly string[] {
  return telemetry.policy.allowedCandidates
    .filter(
      (candidate) =>
        !options.blockedAliases?.has(candidate.alias) &&
        !options.exhaustedAliases?.has(candidate.alias) &&
        !options.unavailableAliases?.has(candidate.alias),
    )
    .map((candidate) => candidate.alias);
}

export class AutoModelRouterService {
  readonly circuitBreaker: AutoModelRouterCircuitBreaker;

  constructor(circuitBreaker?: AutoModelRouterCircuitBreaker) {
    this.circuitBreaker = circuitBreaker ?? new AutoModelRouterCircuitBreaker();
  }

  readonly route = Effect.fn("AutoModelRouterService.route")(
    (
      request: AutoModelRouteRequest,
    ): Effect.Effect<
      AutoModelRouteResult,
      never,
      ServerSettingsService.ServerSettingsService | ChildProcessSpawner.ChildProcessSpawner
    > => {
      const circuitBreaker = this.circuitBreaker;
      return Effect.gen(function* () {
        const validated = validateAutoRouterTelemetry(request.telemetry);
        if (!validated.ok) {
          return {
            decision: null,
            source: "policy_closed" as const,
            privacyRejected: validated.error,
            judgeInvoked: false,
          };
        }
        const telemetry = validated.value;
        const options = request.options ?? {};
        const deterministic = evaluateDeterministicAutoRoute(telemetry, options);
        if (deterministic === null) {
          return {
            decision: null,
            source: "policy_closed" as const,
            judgeInvoked: false,
          };
        }
        if (!deterministic.needsJudge) {
          return {
            decision: deterministic,
            source: "deterministic" as const,
            judgeInvoked: false,
          };
        }

        const nowMs = yield* Clock.currentTimeMillis;
        if (circuitBreaker.isOpen(nowMs)) {
          return {
            decision: {
              ...deterministic,
              reasonCode: "JUDGE_TIMEOUT_FALLBACK",
              needsJudge: false,
            },
            source: "fallback" as const,
            circuitOpen: true,
            judgeInvoked: false,
          };
        }

        const viableAliases = viableAliasesFor(telemetry, options);
        const viableSet = new Set(viableAliases);
        const timeout = request.judgeTimeout ?? AUTO_ROUTER_JUDGE_TIMEOUT;
        const minConfidence =
          request.confidenceThreshold ?? DEFAULT_DETERMINISTIC_CONFIDENCE_THRESHOLD;
        const startMs = nowMs;

        const judgeOutcome = yield* callGeminiDecisionText({
          // Only pass the strictly allowlisted anonymous object validated above.
          input: telemetry,
          questions: buildJudgeQuestions(telemetry, viableAliases),
          timeout,
          clientName: "t3-auto-model-router",
        }).pipe(
          Effect.flatMap((text) =>
            decodeJudgePayload(text).pipe(
              Effect.mapError(() => ({ reason: "invalid-response" as const })),
            ),
          ),
          Effect.map((payload) => ({ ok: true as const, payload })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, reason: error.reason })),
        );

        const endMs = yield* Clock.currentTimeMillis;
        const judgeMs = Math.max(0, endMs - startMs);

        if (!judgeOutcome.ok) {
          circuitBreaker.recordJudgeAttempt({
            nowMs: endMs,
            judgeMs,
            ok: false,
            ...(request.turnDurationEstimateMs !== undefined
              ? { turnDurationMs: request.turnDurationEstimateMs }
              : {}),
          });
          return {
            decision: {
              ...deterministic,
              reasonCode:
                judgeOutcome.reason === "timeout"
                  ? "JUDGE_TIMEOUT_FALLBACK"
                  : "JUDGE_ERROR_FALLBACK",
              needsJudge: false,
            },
            source: "fallback" as const,
            judgeInvoked: true,
          };
        }

        const candidateAnswer = judgeOutcome.payload.answers.candidate;
        const confidence = candidateAnswer.confidence ?? 0;
        if (
          !viableSet.has(candidateAnswer.choice) ||
          !Number.isFinite(confidence) ||
          confidence < 0 ||
          confidence > 1
        ) {
          circuitBreaker.recordJudgeAttempt({
            nowMs: endMs,
            judgeMs,
            ok: false,
            ...(request.turnDurationEstimateMs !== undefined
              ? { turnDurationMs: request.turnDurationEstimateMs }
              : {}),
          });
          return {
            decision: {
              ...deterministic,
              reasonCode: "JUDGE_ERROR_FALLBACK",
              needsJudge: false,
            },
            source: "fallback" as const,
            judgeInvoked: true,
          };
        }

        circuitBreaker.recordJudgeAttempt({
          nowMs: endMs,
          judgeMs,
          ok: true,
          ...(request.turnDurationEstimateMs !== undefined
            ? { turnDurationMs: request.turnDurationEstimateMs }
            : {}),
        });

        if (confidence < minConfidence) {
          return {
            decision: {
              ...deterministic,
              reasonCode: "LOW_CONFIDENCE_FALLBACK",
              confidence,
              needsJudge: false,
            },
            source: "fallback" as const,
            judgeInvoked: true,
          };
        }

        const rawEffort = judgeOutcome.payload.answers.effort?.choice;
        const parsedEffort =
          rawEffort === "low" ||
          rawEffort === "medium" ||
          rawEffort === "high" ||
          rawEffort === "max"
            ? rawEffort
            : deterministic.effort;
        const clampedEffort = clampEffort(parsedEffort, telemetry.policy.effortCeiling);

        // Preserve warm cache: when the deterministic guard flagged cache preservation
        // and burn is not CRITICAL, do not let the judge switch away from the warm alias.
        const preserveWarm =
          deterministic.cachePreserved === true &&
          telemetry.quota.burnState !== "CRITICAL" &&
          candidateAnswer.choice !== deterministic.candidateAlias;

        return {
          decision: {
            candidateAlias: preserveWarm ? deterministic.candidateAlias : candidateAnswer.choice,
            effort: clampedEffort,
            reasonCode: preserveWarm ? "WARM_CACHE_PRESERVED" : "AMBIGUOUS_JUDGE",
            confidence,
            ttlTurns: 1,
            needsJudge: false,
            ...(preserveWarm ? { cachePreserved: true } : {}),
          },
          source: "judge" as const,
          judgeInvoked: true,
        };
      });
    },
  );
}
