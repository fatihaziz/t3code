import * as Schema from "effect/Schema";

export const SoulErasInput = Schema.Struct({
  days: Schema.optional(Schema.Finite),
  model: Schema.optional(Schema.String),
  forceRefresh: Schema.optional(Schema.Boolean),
});
export type SoulErasInput = typeof SoulErasInput.Type;

export const SoulEraEffortStats = Schema.Struct({
  count: Schema.Finite,
  medianSec: Schema.Finite,
  avgTools: Schema.Finite,
  avgReasoningTokens: Schema.Finite,
  stallRatePct: Schema.Finite,
  userCorrectionRatePct: Schema.Finite,
});
export type SoulEraEffortStats = typeof SoulEraEffortStats.Type;

export const SoulEraStats = Schema.Struct({
  index: Schema.Finite,
  id: Schema.String,
  name: Schema.String,
  shortLabel: Schema.String,
  archetype: Schema.String,
  dateRange: Schema.String,
  commitRange: Schema.String,
  commitsCount: Schema.Finite,
  minBytes: Schema.Finite,
  maxBytes: Schema.Finite,
  hasOverlay: Schema.Boolean,
  decisionConfidence: Schema.Finite,
  taskCount: Schema.Finite,
  medianSec: Schema.Finite,
  avgTools: Schema.Finite,
  avgReasoningTokens: Schema.Finite,
  stallRatePct: Schema.Finite,
  userCorrectionRatePct: Schema.Finite,
  verdict: Schema.String,
  verdictTone: Schema.String,
  byEffort: Schema.Record(Schema.String, SoulEraEffortStats),
});
export type SoulEraStats = typeof SoulEraStats.Type;

export const SoulEraKpiHighlight = Schema.Struct({
  eraIndex: Schema.Finite,
  eraName: Schema.String,
  effort: Schema.String,
  medianSec: Schema.Finite,
  taskCount: Schema.Finite,
  userCorrectionRatePct: Schema.Finite,
  multiplierVsPeak: Schema.NullOr(Schema.Finite),
});
export type SoulEraKpiHighlight = typeof SoulEraKpiHighlight.Type;

export const SoulEraKpiSummary = Schema.Struct({
  totalTasks: Schema.Finite,
  dateScope: Schema.String,
  peakEra: Schema.NullOr(SoulEraKpiHighlight),
  worstEra: Schema.NullOr(SoulEraKpiHighlight),
  latestEraIndex: Schema.NullOr(Schema.Finite),
  latestEraName: Schema.NullOr(Schema.String),
  latestEraStallRatePct: Schema.Finite,
  latestEraSizeKb: Schema.Finite,
  latestEraHasOverlay: Schema.Boolean,
});
export type SoulEraKpiSummary = typeof SoulEraKpiSummary.Type;

const RequestCohort = Schema.Struct({
  requests: Schema.Finite,
  corrections: Schema.Finite,
  repeats: Schema.Finite,
  stopped: Schema.Finite,
  met: Schema.Finite,
  missed: Schema.Finite,
  abandoned: Schema.Finite,
  unknown: Schema.Finite,
});

export const SoulErasReport = Schema.Struct({
  unmatchedTurns: Schema.optional(Schema.Finite),
  outcomes: Schema.optional(
    Schema.Struct({
      uninterrupted: RequestCohort,
      restarted: RequestCohort,
      restartEvents: Schema.Finite,
    }),
  ),
  generatedAt: Schema.String,
  repoPath: Schema.String,
  soulFile: Schema.String,
  windowDays: Schema.Finite,
  modelFilter: Schema.String,
  availableModels: Schema.Array(Schema.String),
  eraSource: Schema.String,
  decisionModel: Schema.String,
  decisionElapsedMs: Schema.Finite,
  decisionError: Schema.NullOr(Schema.String),
  totalCommits: Schema.Finite,
  totalTasks: Schema.Finite,
  kpis: SoulEraKpiSummary,
  eras: Schema.Array(SoulEraStats),
});
export type SoulErasReport = typeof SoulErasReport.Type;
