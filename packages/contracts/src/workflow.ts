import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, RunId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { IssueRef } from "./issue.ts";
import { PullRequestRef } from "./pullRequest.ts";

export const WorkflowRunStatus = Schema.Literals([
  "running",
  "waiting",
  "paused",
  "completed",
  "stopped",
  /** Ended by the workflow as not its to do. Lists leave these out unless asked. */
  "skipped",
  "cancelled",
]);
export type WorkflowRunStatus = typeof WorkflowRunStatus.Type;

/**
 * The one thing a run is about, as the workflow declared it: an issue, a pull request, a thread
 * or a web address. Its `kind`, `key` and `address` read as a `WorkflowRunReference`'s.
 */
export const WorkflowRunSubject = Schema.Struct({
  kind: Schema.String,
  key: Schema.String,
  address: Schema.Json,
  /** Empty until something that touched it knew its title. */
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
});
export type WorkflowRunSubject = typeof WorkflowRunSubject.Type;

/**
 * Where a run is, in a line: how many of its steps finished and failed, and the step it is on
 * now. Lists draw progress from it without reading each run's steps.
 */
export const WorkflowRunProgress = Schema.Struct({
  done: Schema.Number,
  failed: Schema.Number,
  /** The step started last, with what kind it is and where it stands. */
  step: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.String,
      status: Schema.String,
      startedAt: Schema.String,
    }),
  ),
});
export type WorkflowRunProgress = typeof WorkflowRunProgress.Type;

export const WorkflowRun = Schema.Struct({
  runId: Schema.String,
  workflow: Schema.String,
  version: Schema.Number,
  title: Schema.String,
  status: WorkflowRunStatus,
  /** Why it is paused, what it waits on, or how it ended. */
  detail: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.Json),
  /** How many times in a row it has been paused by a failing step. */
  pauses: Schema.Number,
  /** Its version is no longer registered, so it cannot go on until that version is back. */
  retired: Schema.Boolean,
  /** When a paused run is resumed without anyone asking; null when it waits for a person. */
  resumesAt: Schema.NullOr(Schema.String),
  /** The run that invoked this one and waits for it; null for a run started by itself. */
  parentRunId: Schema.NullOr(Schema.String),
  /** The step of that run this one was invoked as. */
  parentStep: Schema.NullOr(Schema.String),
  /** What the workflow tagged the run with, for filtering. Absent for a run with no tags. */
  tags: Schema.optional(Schema.Array(Schema.String)),
  /** What the run is about. Absent for a run that declared nothing. */
  subject: Schema.optional(WorkflowRunSubject),
  /** In lists only: where the run is. Absent for a run with no steps yet. */
  progress: Schema.optional(WorkflowRunProgress),
  startedAt: Schema.String,
  updatedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type WorkflowRun = typeof WorkflowRun.Type;

export const WorkflowStep = Schema.Struct({
  name: Schema.String,
  // A sleep's `detail` is when it wakes, as an ISO time. A `queue` step waits for a place in a pool.
  kind: Schema.Literals(["step", "wait", "agent", "ask", "sleep", "queue"]),
  status: Schema.Literals(["running", "completed", "failed"]),
  attempts: Schema.Number,
  detail: Schema.NullOr(Schema.String),
  /** The thread an agent step ran in. */
  threadId: Schema.NullOr(Schema.String),
  /** The linked environment that thread is in; null when it is this one. */
  environmentId: Schema.NullOr(Schema.String),
  /** What it produced: a step's value, an agent's data or reply, the answer to a question. */
  result: Schema.NullOr(Schema.Json),
  /** What an agent said in closing, when its result is data and not that reply. */
  said: Schema.NullOr(Schema.String),
  /** For a `queue` step still waiting, how many asked for a place in its pool before it. */
  ahead: Schema.optional(Schema.Number),
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type WorkflowStep = typeof WorkflowStep.Type;

/** A question a run asked. Answer it with a signal to its run and name. */
export const WorkflowQuestion = Schema.Struct({
  runId: Schema.String,
  name: Schema.String,
  /** What `ask` was given: a title, the choices, and data to lay out. */
  request: Schema.Json,
  /** The kind of question its workflow declared for it. Absent for a question asked without one. */
  kind: Schema.optional(Schema.String),
  askedAt: Schema.String,
  /** The run's latest agent thread, for talking it through before answering. */
  thread: Schema.NullOr(
    Schema.Struct({ threadId: Schema.String, environmentId: Schema.NullOr(Schema.String) }),
  ),
});
export type WorkflowQuestion = typeof WorkflowQuestion.Type;

/** Where a workflow takes requests. `path` holds the hook's secret. */
export const WorkflowHook = Schema.Struct({
  workflow: Schema.String,
  name: Schema.String,
  path: Schema.String,
});
export type WorkflowHook = typeof WorkflowHook.Type;

/** What a client shows of workflows: recent runs, newest first, and the questions still open. */
/** A workflow this server has registered, at its newest version, and what starts it. */
export const WorkflowSummary = Schema.Struct({
  name: Schema.String,
  version: Schema.Number,
  /** In words: "every 1h", "daily at 09:00", "webhook issues". Empty when only started by hand. */
  triggers: Schema.Array(Schema.String),
  /** The kinds of question it declares, in that order, each with its label. Absent when none. */
  asks: Schema.optional(Schema.Array(Schema.Struct({ kind: Schema.String, label: Schema.String }))),
});
export type WorkflowSummary = typeof WorkflowSummary.Type;

/** Something wrong with the definitions: in `file` when it is one file's, at `line` when it names one. */
export const WorkflowDefinitionProblem = Schema.Struct({
  message: Schema.String,
  file: Schema.optional(Schema.String),
  line: Schema.optional(Schema.Number),
});
export type WorkflowDefinitionProblem = typeof WorkflowDefinitionProblem.Type;

/** Which loading of the definitions file is running, and what is wrong with the file now. */
export const WorkflowDefinitionState = Schema.Struct({
  /** Goes up whenever the file is loaded or found wrong, so a client knows to read it again. */
  revision: Schema.Number,
  /** Why the file on disk is not what runs. The last version that loaded keeps running. */
  problem: Schema.NullOr(Schema.String),
});

export const WorkflowDefinitionFile = Schema.Struct({
  name: Schema.String,
  /** The file as it is on disk, which is not what runs while it has problems. */
  source: Schema.String,
  /** The workflows its last good version defines, each as `name@version`. */
  workflows: Schema.Array(Schema.String),
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowDefinitionFile = typeof WorkflowDefinitionFile.Type;

/** The files that define this server's workflows. */
export const WorkflowDefinitionFiles = Schema.Struct({
  /** The folder the files are in. */
  directory: Schema.String,
  /** The server was pointed at one file: no file can be added beside it or taken away. */
  single: Schema.Boolean,
  files: Schema.Array(WorkflowDefinitionFile),
  /** What is wrong between files, such as one workflow defined in two of them. */
  problems: Schema.Array(WorkflowDefinitionProblem),
  ...WorkflowDefinitionState.fields,
});
export type WorkflowDefinitionFiles = typeof WorkflowDefinitionFiles.Type;

export const WorkflowDefinitionGetInput = Schema.Struct({});
/** A file by its name in the folder. Saving a name that is not there yet makes the file. */
export const WorkflowDefinitionSaveInput = Schema.Struct({
  name: Schema.String,
  source: Schema.String,
});
export const WorkflowDefinitionDeleteInput = Schema.Struct({ name: Schema.String });
export const WorkflowDefinitionChangeResult = Schema.Struct({
  /** The file was written or deleted. */
  changed: Schema.Boolean,
  /** Empty when the change is what runs now. With `changed`, why it does not run yet. */
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type WorkflowDefinitionChangeResult = typeof WorkflowDefinitionChangeResult.Type;

/**
 * What waits on a person that the list leaves out: it holds only the newest runs paused or with a
 * question open. `WorkflowCounts` counts them all.
 */
export const WorkflowRunsUnlisted = Schema.Struct({
  runs: Schema.Number,
  questions: Schema.Number,
});
export type WorkflowRunsUnlisted = typeof WorkflowRunsUnlisted.Type;

export const WorkflowRunsSnapshot = Schema.Struct({
  workflows: Schema.Array(WorkflowSummary),
  /** In a list, a large `result` is cut to its first line; the run alone has all of it. */
  runs: Schema.Array(WorkflowRun),
  questions: Schema.Array(WorkflowQuestion),
  definition: Schema.optional(WorkflowDefinitionState),
  /** Absent when the list leaves nothing out. */
  unlisted: Schema.optional(WorkflowRunsUnlisted),
});

/** How much is going on, for a badge that must not cost a list of runs to keep current. */
export const WorkflowCounts = Schema.Struct({
  /** Open questions and paused runs: what waits on a person. */
  needsYou: Schema.Number,
  /** Runs that have not ended. */
  active: Schema.Number,
  /** Runs there have ever been, so a client knows whether workflows are in use at all. */
  total: Schema.Number,
});
export type WorkflowCounts = typeof WorkflowCounts.Type;
export type WorkflowRunsSnapshot = typeof WorkflowRunsSnapshot.Type;

/** What changed in the runs list since the last frame a watcher was sent. */
export const WorkflowRunsChange = Schema.TaggedStruct("changed", {
  /** Runs new to the list or different from what was last sent. */
  runs: Schema.Array(WorkflowRun),
  /** Runs that left the list. */
  removed: Schema.Array(Schema.String),
  /** Questions newly asked or different from what was last sent. */
  questions: Schema.Array(WorkflowQuestion),
  /** Questions no longer open, by run and question name. */
  closed: Schema.Array(Schema.Struct({ runId: Schema.String, name: Schema.String })),
  /** What the list leaves out now. Absent when it leaves nothing out. */
  unlisted: Schema.optional(WorkflowRunsUnlisted),
});

/**
 * A frame of `workflows.subscribe`: the whole list, or with `changes` asked for, what changed
 * since the last frame. A server older than `changes` ignores it and sends whole lists.
 */
export const WorkflowRunsUpdate = Schema.Union([WorkflowRunsSnapshot, WorkflowRunsChange]);
export type WorkflowRunsUpdate = typeof WorkflowRunsUpdate.Type;

function isRunsSorted(runs: ReadonlyArray<WorkflowRun>): boolean {
  for (let i = 1; i < runs.length; i += 1) {
    if (runs[i - 1]!.startedAt < runs[i]!.startedAt) return false;
  }
  return true;
}

function isQuestionsSorted(questions: ReadonlyArray<WorkflowQuestion>): boolean {
  for (let i = 1; i < questions.length; i += 1) {
    if (byQuestionOrder(questions[i - 1]!, questions[i]!) > 0) return false;
  }
  return true;
}

/** The list once `update` is applied, in the order the server lists runs: newest first. */
export function applyWorkflowRunsUpdate(
  snapshot: WorkflowRunsSnapshot | undefined,
  update: WorkflowRunsUpdate,
): WorkflowRunsSnapshot {
  if (!("_tag" in update)) return update;
  const runsUnchanged = update.runs.length === 0 && update.removed.length === 0;
  const questionsUnchanged = update.questions.length === 0 && update.closed.length === 0;
  if (
    snapshot !== undefined &&
    runsUnchanged &&
    questionsUnchanged &&
    update.unlisted === snapshot.unlisted &&
    isRunsSorted(snapshot.runs) &&
    isQuestionsSorted(snapshot.questions)
  ) {
    return snapshot;
  }
  const { unlisted: _, ...base } = snapshot ?? { workflows: [], runs: [], questions: [] };
  // Stable sorts, so entries of the same moment keep the order they were sent in.
  const runs = runsUnchanged
    ? isRunsSorted(base.runs)
      ? base.runs
      : [...base.runs].sort(byRunStartedDesc)
    : merged(base.runs, update.runs, update.removed, workflowRunKey).sort(byRunStartedDesc);
  let questions: ReadonlyArray<WorkflowQuestion>;
  if (questionsUnchanged) {
    questions = isQuestionsSorted(base.questions)
      ? base.questions
      : [...base.questions].sort(byQuestionOrder);
  } else {
    const closedKeys =
      update.closed.length === 0 ? EMPTY_STRING_ARRAY : update.closed.map(workflowQuestionKey);
    questions = merged(base.questions, update.questions, closedKeys, workflowQuestionKey).sort(
      byQuestionOrder,
    );
  }
  return {
    ...base,
    runs,
    questions,
    ...(update.unlisted === undefined ? {} : { unlisted: update.unlisted }),
  };
}

const EMPTY_STRING_ARRAY: ReadonlyArray<string> = [];

const workflowRunKey = (run: WorkflowRun) => run.runId;

const byRunStartedDesc = (left: WorkflowRun, right: WorkflowRun) =>
  left.startedAt === right.startedAt ? 0 : left.startedAt < right.startedAt ? 1 : -1;

const byQuestionOrder = (left: WorkflowQuestion, right: WorkflowQuestion) =>
  // As the server orders them, so a question added later sits where a whole list puts it.
  byText(left.askedAt, right.askedAt) ||
  byText(left.runId, right.runId) ||
  byText(left.name, right.name);

const byText = (left: string, right: string) => (left === right ? 0 : left < right ? -1 : 1);

/** What names an open question: one run asks one question of a name at a time. */
export const workflowQuestionKey = (question: { readonly runId: string; readonly name: string }) =>
  `${question.runId.length}:${question.runId}:${question.name}`;

/** `held` with `changed` put in place of their earlier versions and `gone` left out. */
function merged<A>(
  held: ReadonlyArray<A>,
  changed: ReadonlyArray<A>,
  gone: ReadonlyArray<string>,
  key: (entry: A) => string,
): Array<A> {
  const hasChanged = changed.length > 0;
  const fresh = hasChanged ? new Map<string, A>() : null;
  if (fresh !== null) {
    for (let i = 0; i < changed.length; i += 1) {
      const entry = changed[i]!;
      fresh.set(key(entry), entry);
    }
  }
  const left = gone.length > 0 ? new Set(gone) : null;
  const kept: Array<A> = [];
  for (let i = 0; i < held.length; i += 1) {
    const entry = held[i]!;
    const id = key(entry);
    if (left !== null && left.has(id)) continue;
    if (fresh !== null) {
      const next = fresh.get(id);
      if (next !== undefined) {
        fresh.delete(id);
        kept.push(next);
        continue;
      }
    }
    kept.push(entry);
  }
  if (fresh === null || fresh.size === 0) {
    return kept;
  }
  const out: Array<A> = [];
  for (const entry of fresh.values()) {
    out.push(entry);
  }
  for (let i = 0; i < kept.length; i += 1) {
    out.push(kept[i]!);
  }
  return out;
}

export const WorkflowRunsSubscribeInput = Schema.Struct({
  /** Send what changed after the first list instead of the whole list every time. */
  changes: Schema.optionalKey(Schema.Boolean),
});

export const WorkflowRunGetInput = Schema.Struct({ runId: Schema.String });

/**
 * Runs whose subject is at the web address `subject`, or is the `issue` or `pullRequest` given:
 * a listing and an item's own view do not always write one item's address the same way.
 */
export const WorkflowRunsAboutInput = Schema.Struct({
  subject: Schema.String,
  issue: Schema.optionalKey(IssueRef),
  pullRequest: Schema.optionalKey(PullRequestRef),
});
export type WorkflowRunsAboutInput = typeof WorkflowRunsAboutInput.Type;
/** Those runs, newest first and 500 at most, with the questions they have open. */
export const WorkflowRunsAbout = Schema.Struct({
  runs: Schema.Array(WorkflowRun),
  questions: Schema.Array(WorkflowQuestion),
});
export type WorkflowRunsAbout = typeof WorkflowRunsAbout.Type;

/**
 * Something a run touched: an issue, a pull request, or a kind added later. `kind` is open, so a
 * client shows a kind it does not know by its title and `url`. `key` is the thing's identity in
 * its kind; `address` is whatever that kind needs to open it.
 */
export const WorkflowRunReference = Schema.Struct({
  ...WorkflowRunSubject.fields,
  /** A word for where it stands, such as `open`, `merged` or `closed`. */
  state: Schema.NullOr(Schema.String),
  /** The steps that touched it, in the order they first did. */
  steps: Schema.Array(Schema.String),
  origin: Schema.Literals(["trigger", "step"]),
});
export type WorkflowRunReference = typeof WorkflowRunReference.Type;

/**
 * The kinds of reference runs record today. `address` is an `IssueRef`, a `PullRequestRef`,
 * `{ threadId }` or `{ url }`.
 */
export const WorkflowReferenceKind = {
  issue: "issue",
  pullRequest: "pullRequest",
  thread: "thread",
  url: "url",
} as const;
export const WorkflowIssueAddress = IssueRef;
export const WorkflowPullRequestAddress = PullRequestRef;

/** One run with its steps, in the order they started, and what it touched. */
export const WorkflowRunDetail = Schema.Struct({
  run: WorkflowRun,
  steps: Schema.Array(WorkflowStep),
  references: Schema.Array(WorkflowRunReference),
  /** The questions it has open, for a run the list leaves out. Absent from an older server. */
  questions: Schema.optional(Schema.Array(WorkflowQuestion)),
  /** Summaries of the runs it directly invoked, including runs the list leaves out. */
  children: Schema.optional(Schema.Array(WorkflowRun)),
});
export type WorkflowRunDetail = typeof WorkflowRunDetail.Type;

/** A person's answer to a `WorkflowQuestion`: one of its choices and, if they gave one, why. */
export const WorkflowAnswerInput = Schema.Struct({
  runId: Schema.String,
  name: Schema.String,
  choice: Schema.String,
  reason: Schema.optional(Schema.String),
});

export const WorkflowRunResumeInput = Schema.Struct({ runId: Schema.String });

export const WorkflowRunCancelInput = Schema.Struct({
  runId: Schema.String,
  reason: Schema.optional(Schema.String),
});

export class WorkflowRequestError extends Schema.TaggedError<WorkflowRequestError>()(
  "WorkflowRequestError",
  { message: Schema.String },
) {}

export const ThreadWorkflowCoreStage = Schema.Literals(["FRAME", "EXPLORE", "BUILD", "PROVE"]);
export type ThreadWorkflowCoreStage = typeof ThreadWorkflowCoreStage.Type;

export const ThreadWorkflowStage = Schema.Literals([
  "FRAME",
  "EXPLORE",
  "BUILD",
  "PROVE",
  "BLOCKED",
  "DONE",
]);
export type ThreadWorkflowStage = typeof ThreadWorkflowStage.Type;

export const ThreadWorkflowCheckStatus = Schema.Literals(["pending", "passed", "failed"]);
export type ThreadWorkflowCheckStatus = typeof ThreadWorkflowCheckStatus.Type;

export const ThreadWorkflowAcceptanceCheck = Schema.Struct({
  id: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  required: Schema.Boolean,
  status: ThreadWorkflowCheckStatus,
  owner: Schema.NullOr(TrimmedNonEmptyString),
  evidence: Schema.NullOr(TrimmedNonEmptyString),
  verifiedAt: Schema.NullOr(IsoDateTime),
  verifiedByRunId: Schema.NullOr(RunId),
  verifiedRound: Schema.NullOr(NonNegativeInt),
});
export type ThreadWorkflowAcceptanceCheck = typeof ThreadWorkflowAcceptanceCheck.Type;

export const ThreadWorkflowWorkerStatus = Schema.Literals([
  "active",
  "completed",
  "blocked",
  "cancelled",
]);
export type ThreadWorkflowWorkerStatus = typeof ThreadWorkflowWorkerStatus.Type;

const WorkflowUsage = Schema.Struct({
  inputTokens: Schema.optional(NonNegativeInt),
  outputTokens: Schema.optional(NonNegativeInt),
  usageStatus: Schema.Literals(["complete", "partial", "unavailable"]),
});
export type WorkflowUsage = typeof WorkflowUsage.Type;

const WorkflowTurn = Schema.Struct({
  ...WorkflowUsage.fields,
  turnId: Schema.String,
  workerId: Schema.NullOr(Schema.String),
});

export const ThreadWorkflowAssistantMode = Schema.Struct({
  enabled: Schema.Boolean,
  workerModel: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ThreadWorkflowAssistantMode = typeof ThreadWorkflowAssistantMode.Type;

export const ThreadWorkflowWorkerDecision = Schema.Struct({
  source: Schema.Literals(["jev", "omp", "decision2"]),
  judge: Schema.optional(TrimmedNonEmptyString),
  fitJudge: Schema.optional(TrimmedNonEmptyString),
  selector: TrimmedNonEmptyString,
  thinking: TrimmedNonEmptyString,
  spawnModel: TrimmedNonEmptyString,
  quota: Schema.Literals(["available", "unknown"]),
});
export type ThreadWorkflowWorkerDecision = typeof ThreadWorkflowWorkerDecision.Type;

// Older snapshots unconditionally stamped "jev", even for deterministic fallbacks.
export function workflowDecisionSource(
  decision: Pick<ThreadWorkflowWorkerDecision, "judge" | "fitJudge">,
) {
  const matchesBoth = (pattern: RegExp) =>
    pattern.test(decision.judge ?? "") && pattern.test(decision.fitJudge ?? "");
  if (matchesBoth(/^google\/gemini-decision(?:-|$)/)) return "decision2";
  return matchesBoth(/^typesafe\/jev(?:-|$)/) ? "jev" : "omp";
}

export const ThreadWorkflowWorker = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  workerDecision: Schema.optional(ThreadWorkflowWorkerDecision),
  name: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.Literals(["provider_native", "app_owned"])),
  provider: Schema.optional(Schema.String),
  selectedProvider: Schema.optional(Schema.String),
  selectedModel: Schema.optional(Schema.String),
  executedModel: Schema.optional(Schema.String),
  selectedEffort: Schema.optional(Schema.String),
  executedEffort: Schema.optional(Schema.String),
  executionStatus: Schema.optional(Schema.String),
  delegationContext: Schema.optional(
    Schema.Struct({
      toolBytes: NonNegativeInt,
      handoffBytes: NonNegativeInt,
    }),
  ),
  usage: Schema.optional(WorkflowUsage),
  scope: TrimmedNonEmptyString,
  role: Schema.optional(TrimmedNonEmptyString),
  status: ThreadWorkflowWorkerStatus,
  ownerRunId: Schema.optional(Schema.NullOr(RunId)),
  updatedAt: IsoDateTime,
});
export type ThreadWorkflowWorker = typeof ThreadWorkflowWorker.Type;

export const ThreadWorkflowBlockingCategory = Schema.Literals([
  "failed_requirement",
  "regression",
  "design_invalidation",
]);
export type ThreadWorkflowBlockingCategory = typeof ThreadWorkflowBlockingCategory.Type;

export const ThreadWorkflowFindingCategory = Schema.Literals([
  "failed_requirement",
  "regression",
  "design_invalidation",
  "cleanup",
  "suggestion",
  "style",
]);
export type ThreadWorkflowFindingCategory = typeof ThreadWorkflowFindingCategory.Type;

export const isBlockingWorkflowFindingCategory = (
  category: ThreadWorkflowFindingCategory,
): category is ThreadWorkflowBlockingCategory =>
  category === "failed_requirement" ||
  category === "regression" ||
  category === "design_invalidation";

export const ThreadWorkflowFinding = Schema.Struct({
  id: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  category: ThreadWorkflowFindingCategory,
  blocking: Schema.Boolean,
  affectedCheckIds: Schema.Array(TrimmedNonEmptyString),
  recordedAt: IsoDateTime,
  repairRound: NonNegativeInt,
});
export type ThreadWorkflowFinding = typeof ThreadWorkflowFinding.Type;

export const ThreadWorkflowBlocker = Schema.Struct({
  reason: TrimmedNonEmptyString,
  resumeCondition: TrimmedNonEmptyString,
  blockedAt: IsoDateTime,
});
export type ThreadWorkflowBlocker = typeof ThreadWorkflowBlocker.Type;

export const ThreadWorkflowAcceptedPlan = Schema.Struct({
  planId: TrimmedNonEmptyString,
  summary: Schema.optional(TrimmedNonEmptyString),
  coveredStages: Schema.Array(ThreadWorkflowCoreStage),
  acceptedAt: IsoDateTime,
});
export type ThreadWorkflowAcceptedPlan = typeof ThreadWorkflowAcceptedPlan.Type;

export const ThreadWorkflowWorkerCounts = Schema.Struct({
  active: NonNegativeInt,
  completed: NonNegativeInt,
  blocked: NonNegativeInt,
  total: NonNegativeInt,
});
export type ThreadWorkflowWorkerCounts = typeof ThreadWorkflowWorkerCounts.Type;

export const ThreadWorkflowState = Schema.Struct({
  assistantMode: Schema.optional(ThreadWorkflowAssistantMode),
  stage: ThreadWorkflowStage,
  /** Preserved stage when `stage === "BLOCKED"`, so resume returns to it. */
  interruptedStage: Schema.NullOr(ThreadWorkflowCoreStage),
  /** Auto starts on (`true`). */
  auto: Schema.Boolean,
  /** Number of repair batches sent back from review. Starts at 0. */
  repairRound: NonNegativeInt,
  /** Current main run owning parent workflow transitions. */
  ownerRunId: Schema.NullOr(RunId),
  /** Plan-only requests can finish after checking the plan without entering BUILD. */
  planOnly: Schema.Boolean,
  /** FRAME */
  outcome: Schema.NullOr(TrimmedNonEmptyString),
  scope: Schema.NullOr(TrimmedNonEmptyString),
  acceptanceChecks: Schema.Array(ThreadWorkflowAcceptanceCheck),
  /** EXPLORE */
  designDecision: Schema.NullOr(TrimmedNonEmptyString),
  observations: Schema.Array(TrimmedNonEmptyString),
  /** BUILD */
  deliverable: Schema.NullOr(TrimmedNonEmptyString),
  workers: Schema.Array(ThreadWorkflowWorker),
  usageTurns: Schema.optional(Schema.Array(WorkflowTurn)),
  usageTruncated: Schema.optional(Schema.Boolean),
  /** Previously accepted plans satisfying the stages they already cover. */
  acceptedPlans: Schema.Array(ThreadWorkflowAcceptedPlan),
  /** Stages completed or satisfied by an accepted plan. */
  satisfiedStages: Schema.Array(ThreadWorkflowCoreStage),
  /** Review findings recorded across rounds (both blocking and non-blocking). */
  findings: Schema.Array(ThreadWorkflowFinding),
  /** Active blocker when `stage === "BLOCKED"`. */
  blocker: Schema.NullOr(ThreadWorkflowBlocker),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ThreadWorkflowState = typeof ThreadWorkflowState.Type;

export const ThreadWorkflowSummary = Schema.Struct({
  assistantMode: Schema.optional(ThreadWorkflowAssistantMode),
  stage: ThreadWorkflowStage,
  interruptedStage: Schema.NullOr(ThreadWorkflowCoreStage),
  auto: Schema.Boolean,
  repairRound: NonNegativeInt,
  currentTask: Schema.NullOr(TrimmedNonEmptyString),
  ownerRunId: Schema.NullOr(RunId),
  planOnly: Schema.Boolean,
  workerCounts: ThreadWorkflowWorkerCounts,
  executions: Schema.optional(Schema.Array(ThreadWorkflowWorker)),
  usageTruncated: Schema.optional(Schema.Boolean),
  steeringUsage: Schema.optional(WorkflowUsage),
  workerUsage: Schema.optional(WorkflowUsage),
  openCheckCount: NonNegativeInt,
  passedCheckCount: NonNegativeInt,
  totalCheckCount: NonNegativeInt,
  /** First open (non-passed) acceptance check for status and expanded views. */
  openCheck: Schema.NullOr(ThreadWorkflowAcceptanceCheck),
  blocker: Schema.NullOr(ThreadWorkflowBlocker),
  updatedAt: IsoDateTime,
});
export type ThreadWorkflowSummary = typeof ThreadWorkflowSummary.Type;

export const ThreadWorkflowActorRole = Schema.Literals(["main", "child", "user"]);
export type ThreadWorkflowActorRole = typeof ThreadWorkflowActorRole.Type;

export const ThreadWorkflowCheckInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  required: Schema.optional(Schema.Boolean),
  owner: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ThreadWorkflowCheckInput = typeof ThreadWorkflowCheckInput.Type;

export const ThreadWorkflowWorkerInput = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  scope: TrimmedNonEmptyString,
  role: Schema.optional(TrimmedNonEmptyString),
  status: ThreadWorkflowWorkerStatus,
  ownerRunId: Schema.optional(Schema.NullOr(RunId)),
});
export type ThreadWorkflowWorkerInput = typeof ThreadWorkflowWorkerInput.Type;

export const ThreadWorkflowEvidenceInput = Schema.Struct({
  checkId: TrimmedNonEmptyString,
  status: Schema.Literals(["passed", "failed"]),
  evidence: TrimmedNonEmptyString,
  owner: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ThreadWorkflowEvidenceInput = typeof ThreadWorkflowEvidenceInput.Type;

export const ThreadWorkflowFindingInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  category: ThreadWorkflowFindingCategory,
  affectedCheckIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type ThreadWorkflowFindingInput = typeof ThreadWorkflowFindingInput.Type;

export const ThreadWorkflowAcceptedPlanInput = Schema.Struct({
  planId: TrimmedNonEmptyString,
  summary: Schema.optional(TrimmedNonEmptyString),
  coveredStages: Schema.Array(ThreadWorkflowCoreStage),
});
export type ThreadWorkflowAcceptedPlanInput = typeof ThreadWorkflowAcceptedPlanInput.Type;

export const ThreadWorkflowPhaseOperation = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("set_assistant_mode"),
    assistantMode: ThreadWorkflowAssistantMode,
  }),
  Schema.Struct({
    action: Schema.Literal("frame"),
    assistantMode: Schema.optional(ThreadWorkflowAssistantMode),
    outcome: TrimmedNonEmptyString,
    scope: TrimmedNonEmptyString,
    acceptanceChecks: Schema.Array(ThreadWorkflowCheckInput),
    planOnly: Schema.optional(Schema.Boolean),
    auto: Schema.optional(Schema.Boolean),
    acceptedPlan: Schema.optional(ThreadWorkflowAcceptedPlanInput),
  }),
  Schema.Struct({
    action: Schema.Literal("explore"),
    designDecision: TrimmedNonEmptyString,
    observations: Schema.Array(TrimmedNonEmptyString),
    acceptedPlan: Schema.optional(ThreadWorkflowAcceptedPlanInput),
  }),
  Schema.Struct({
    action: Schema.Literal("build"),
    deliverable: TrimmedNonEmptyString,
    workers: Schema.optional(Schema.Array(ThreadWorkflowWorkerInput)),
  }),
  Schema.Struct({
    action: Schema.Literal("prove"),
    evidence: Schema.Array(ThreadWorkflowEvidenceInput),
  }),
  Schema.Struct({
    action: Schema.Literal("review"),
    findings: Schema.Array(ThreadWorkflowFindingInput),
  }),
  Schema.Struct({
    action: Schema.Literal("block"),
    reason: TrimmedNonEmptyString,
    resumeCondition: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("resume"),
    resolution: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    action: Schema.Literal("complete"),
  }),
  Schema.Struct({
    action: Schema.Literal("set_auto"),
    auto: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("accept_plan"),
    plan: ThreadWorkflowAcceptedPlanInput,
  }),
]);
export type ThreadWorkflowPhaseOperation = typeof ThreadWorkflowPhaseOperation.Type;

function threadWorkflowWorkerCounts(
  workers: ReadonlyArray<ThreadWorkflowWorker>,
): ThreadWorkflowWorkerCounts {
  let active = 0;
  let completed = 0;
  let blocked = 0;
  for (const worker of workers) {
    if (worker.status === "active") active += 1;
    else if (worker.status === "completed") completed += 1;
    else if (worker.status === "blocked") blocked += 1;
  }
  return {
    active,
    completed,
    blocked,
    total: workers.length,
  };
}

export function workflowUsage(
  rows: readonly (WorkflowUsage | undefined)[],
  truncated = false,
): WorkflowUsage {
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let partial = truncated;
  for (const row of rows) {
    if (row?.usageStatus !== "complete") partial = true;
    if (!row || row.usageStatus === "unavailable") continue;
    if (row.inputTokens !== undefined) inputTokens = (inputTokens ?? 0) + row.inputTokens;
    if (row.outputTokens !== undefined) outputTokens = (outputTokens ?? 0) + row.outputTokens;
  }
  return {
    inputTokens,
    outputTokens,
    usageStatus:
      inputTokens === undefined && outputTokens === undefined
        ? "unavailable"
        : partial
          ? "partial"
          : "complete",
  };
}

export function threadWorkflowSummary(
  state: ThreadWorkflowState | null | undefined,
): ThreadWorkflowSummary | undefined {
  if (state == null) return undefined;
  let passedCheckCount = 0;
  let openCheckCount = 0;
  let openCheck: ThreadWorkflowAcceptanceCheck | null = null;
  for (const check of state.acceptanceChecks) {
    if (check.status === "passed") {
      passedCheckCount += 1;
    } else {
      openCheckCount += 1;
      if (openCheck === null) {
        openCheck = check;
      }
    }
  }
  const executions = state.workers.filter((worker) => worker.origin !== undefined);
  const workerTurns = state.usageTurns?.filter((row) => row.workerId !== null);
  return {
    stage: state.stage,
    ...(state.assistantMode ? { assistantMode: state.assistantMode } : {}),
    ...(executions.length || state.usageTurns?.length
      ? {
          executions,
          ...(state.usageTruncated ? { usageTruncated: true } : {}),
          steeringUsage: workflowUsage(
            state.usageTurns?.filter((row) => row.workerId === null) ?? [],
            state.usageTruncated,
          ),
          workerUsage: workflowUsage(
            workerTurns?.length ? workerTurns : executions.map((worker) => worker.usage),
            state.usageTruncated ||
              executions.some((worker) => worker.usage?.usageStatus !== "complete"),
          ),
        }
      : {}),
    interruptedStage: state.interruptedStage,
    auto: state.auto,
    repairRound: state.repairRound,
    currentTask: state.deliverable ?? state.outcome,
    ownerRunId: state.ownerRunId,
    planOnly: state.planOnly,
    workerCounts: threadWorkflowWorkerCounts(state.workers),
    openCheckCount,
    passedCheckCount,
    totalCheckCount: state.acceptanceChecks.length,
    openCheck,
    blocker: state.blocker,
    updatedAt: state.updatedAt,
  };
}
