import {
  isBlockingWorkflowFindingCategory,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type RunId,
  type ThreadWorkflowAcceptanceCheck,
  type ThreadWorkflowAcceptedPlan,
  type ThreadWorkflowActorRole,
  type ThreadWorkflowCoreStage,
  type ThreadWorkflowFinding,
  type ThreadWorkflowPhaseOperation,
  type ThreadWorkflowState,
  type ThreadWorkflowWorker,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";

export type ThreadWorkflowPhaseCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "thread.workflow-phase" }
>;

export interface WorkflowAuthorityContext {
  /** Currently active main run on the thread, or null when no main run is active. */
  readonly currentMainRunId: RunId | null;
  /** Run IDs known to be terminal, interrupted, cancelled, queued, or superseded. */
  readonly inactiveRunIds: ReadonlySet<RunId>;
  /** Whether the thread has any recorded runs. */
  readonly hasRuns: boolean;
}

const ACTIVE_MAIN_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export function deriveWorkflowAuthority(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>,
): WorkflowAuthorityContext {
  let currentMainRun: Pick<OrchestrationV2Run, "id" | "ordinal" | "status"> | null = null;
  for (const run of runs) {
    if (!ACTIVE_MAIN_RUN_STATUSES.has(run.status)) continue;
    if (currentMainRun === null || run.ordinal > currentMainRun.ordinal) {
      currentMainRun = run;
    }
  }
  const inactiveRunIds = new Set<RunId>();
  for (const run of runs) {
    if (currentMainRun === null || run.id !== currentMainRun.id) {
      inactiveRunIds.add(run.id);
    }
  }
  return {
    currentMainRunId: currentMainRun?.id ?? null,
    inactiveRunIds,
    hasRuns: runs.length > 0,
  };
}

function resolveAuthoritativeOwnerRun(input: {
  readonly authority: WorkflowAuthorityContext;
  readonly actorRunId?: RunId | undefined;
  readonly actorRole?: ThreadWorkflowActorRole | undefined;
  readonly state: ThreadWorkflowState | null;
  readonly action: ThreadWorkflowPhaseOperation["action"];
}): Result.Result<RunId | null, string> {
  const { authority, actorRunId, actorRole, state, action } = input;
  if (actorRole === "child") {
    return Result.fail("Child or subagent completions cannot advance the parent workflow.");
  }
  if (actorRunId !== undefined) {
    if (authority.inactiveRunIds.has(actorRunId)) {
      return Result.fail(
        `Superseded or inactive run ${actorRunId} cannot advance the parent workflow.`,
      );
    }
    if (authority.currentMainRunId !== null && actorRunId !== authority.currentMainRunId) {
      return Result.fail(
        `Run ${actorRunId} is not the current main run (${authority.currentMainRunId}) and cannot advance the parent workflow.`,
      );
    }
    if (authority.hasRuns && authority.currentMainRunId === null) {
      return Result.fail(
        `No active main run is attached; run ${actorRunId} cannot advance the parent workflow.`,
      );
    }
    return Result.succeed(actorRunId);
  }
  if (actorRole === "main") {
    if (authority.currentMainRunId !== null) {
      return Result.succeed(authority.currentMainRunId);
    }
    if (authority.hasRuns && action !== "set_auto") {
      return Result.fail("No active main run is attached to advance the parent workflow.");
    }
    return Result.succeed(state?.ownerRunId ?? null);
  }
  return Result.succeed(authority.currentMainRunId ?? state?.ownerRunId ?? null);
}

const CORE_STAGE_ORDER: ReadonlyArray<ThreadWorkflowCoreStage> = [
  "FRAME",
  "EXPLORE",
  "BUILD",
  "PROVE",
];

function addSatisfiedStages(
  existing: ReadonlyArray<ThreadWorkflowCoreStage>,
  toAdd: ReadonlyArray<ThreadWorkflowCoreStage>,
): Array<ThreadWorkflowCoreStage> {
  const set = new Set<ThreadWorkflowCoreStage>(existing);
  for (const stage of toAdd) {
    set.add(stage);
  }
  return CORE_STAGE_ORDER.filter((stage) => set.has(stage));
}

function removeSatisfiedStages(
  existing: ReadonlyArray<ThreadWorkflowCoreStage>,
  toRemove: ReadonlyArray<ThreadWorkflowCoreStage>,
): Array<ThreadWorkflowCoreStage> {
  const drop = new Set<ThreadWorkflowCoreStage>(toRemove);
  return existing.filter((stage) => !drop.has(stage));
}

function createInitialWorkflowState(
  nowIso: string,
  ownerRunId: RunId | null,
  auto = true,
): ThreadWorkflowState {
  return {
    stage: "FRAME",
    interruptedStage: null,
    auto,
    repairRound: 0,
    ownerRunId,
    planOnly: false,
    outcome: null,
    scope: null,
    acceptanceChecks: [],
    designDecision: null,
    observations: [],
    deliverable: null,
    workers: [],
    acceptedPlans: [],
    satisfiedStages: [],
    findings: [],
    blocker: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function mergeAcceptedPlan(
  existing: ReadonlyArray<ThreadWorkflowAcceptedPlan>,
  incoming:
    | {
        readonly planId: string;
        readonly summary?: string | undefined;
        readonly coveredStages: ReadonlyArray<ThreadWorkflowCoreStage>;
      }
    | undefined,
  nowIso: string,
): {
  readonly plans: Array<ThreadWorkflowAcceptedPlan>;
  readonly coveredStages: ReadonlyArray<ThreadWorkflowCoreStage>;
} {
  if (incoming === undefined) {
    return { plans: [...existing], coveredStages: [] };
  }
  const normalized: ThreadWorkflowAcceptedPlan = {
    planId: incoming.planId,
    ...(incoming.summary === undefined ? {} : { summary: incoming.summary }),
    coveredStages: addSatisfiedStages([], incoming.coveredStages),
    acceptedAt: nowIso,
  };
  const next = existing.filter((plan) => plan.planId !== incoming.planId);
  next.push(normalized);
  return { plans: next, coveredStages: normalized.coveredStages };
}

export function decideThreadWorkflowState(input: {
  readonly current: ThreadWorkflowState | null | undefined;
  readonly operation: ThreadWorkflowPhaseOperation;
  readonly authority: WorkflowAuthorityContext;
  readonly actorRunId?: RunId | undefined;
  readonly actorRole?: ThreadWorkflowActorRole | undefined;
  readonly now: DateTime.Utc;
}): Result.Result<ThreadWorkflowState, string> {
  const state = input.current ?? null;
  const nowIso = DateTime.formatIso(input.now);
  const ownerResult = resolveAuthoritativeOwnerRun({
    authority: input.authority,
    actorRunId: input.actorRunId,
    actorRole: input.actorRole,
    state,
    action: input.operation.action,
  });
  if (Result.isFailure(ownerResult)) {
    return Result.fail(ownerResult.failure);
  }
  const ownerRunId = ownerResult.success;
  const op = input.operation;

  switch (op.action) {
    case "set_auto": {
      const base = state ?? createInitialWorkflowState(nowIso, ownerRunId, op.auto);
      return Result.succeed({
        ...base,
        auto: op.auto,
        ownerRunId,
        updatedAt: nowIso,
      });
    }

    case "accept_plan": {
      const base = state ?? createInitialWorkflowState(nowIso, ownerRunId, true);
      const { plans, coveredStages } = mergeAcceptedPlan(base.acceptedPlans, op.plan, nowIso);
      return Result.succeed({
        ...base,
        ownerRunId,
        acceptedPlans: plans,
        satisfiedStages: addSatisfiedStages(base.satisfiedStages, coveredStages),
        updatedAt: nowIso,
      });
    }

    case "frame": {
      if (op.acceptanceChecks.length === 0) {
        return Result.fail("FRAME requires at least one acceptance check.");
      }
      const seenIds = new Set<string>();
      for (const check of op.acceptanceChecks) {
        if (seenIds.has(check.id)) {
          return Result.fail(`Duplicate acceptance check id: ${check.id}.`);
        }
        seenIds.add(check.id);
      }
      const base = state ?? createInitialWorkflowState(nowIso, ownerRunId, op.auto ?? true);
      const priorById = new Map(base.acceptanceChecks.map((check) => [check.id, check]));
      const acceptanceChecks: Array<ThreadWorkflowAcceptanceCheck> = op.acceptanceChecks.map(
        (check) => {
          const prior = priorById.get(check.id);
          if (prior !== undefined && prior.description === check.description) {
            return {
              ...prior,
              required: check.required ?? true,
              owner: check.owner === undefined ? prior.owner : check.owner,
            };
          }
          return {
            id: check.id,
            description: check.description,
            required: check.required ?? true,
            status: "pending",
            owner: check.owner ?? null,
            evidence: null,
            verifiedAt: null,
            verifiedByRunId: null,
            verifiedRound: null,
          };
        },
      );
      const { plans, coveredStages } = mergeAcceptedPlan(
        base.acceptedPlans,
        op.acceptedPlan,
        nowIso,
      );
      return Result.succeed({
        ...base,
        stage: "FRAME",
        interruptedStage: null,
        blocker: null,
        auto: op.auto ?? base.auto,
        planOnly: op.planOnly ?? base.planOnly,
        ownerRunId,
        outcome: op.outcome,
        scope: op.scope,
        acceptanceChecks,
        acceptedPlans: plans,
        satisfiedStages: addSatisfiedStages(base.satisfiedStages, ["FRAME", ...coveredStages]),
        updatedAt: nowIso,
      });
    }

    case "explore": {
      if (state === null) {
        return Result.fail("Cannot enter EXPLORE before FRAME or an accepted plan.");
      }
      if (state.stage === "BLOCKED") {
        return Result.fail("Workflow is BLOCKED; resume before entering EXPLORE.");
      }
      if (!state.satisfiedStages.includes("FRAME")) {
        return Result.fail("FRAME must be satisfied before entering EXPLORE.");
      }
      if (op.observations.length === 0) {
        return Result.fail(
          "EXPLORE requires at least one observation supporting the design decision.",
        );
      }
      const { plans, coveredStages } = mergeAcceptedPlan(
        state.acceptedPlans,
        op.acceptedPlan,
        nowIso,
      );
      return Result.succeed({
        ...state,
        stage: "EXPLORE",
        ownerRunId,
        designDecision: op.designDecision,
        observations: [...op.observations],
        acceptedPlans: plans,
        satisfiedStages: addSatisfiedStages(state.satisfiedStages, ["EXPLORE", ...coveredStages]),
        updatedAt: nowIso,
      });
    }

    case "build": {
      if (state === null) {
        return Result.fail("Cannot enter BUILD before FRAME and EXPLORE.");
      }
      if (state.stage === "BLOCKED") {
        return Result.fail("Workflow is BLOCKED; resume before entering BUILD.");
      }
      if (!state.satisfiedStages.includes("FRAME") || !state.satisfiedStages.includes("EXPLORE")) {
        return Result.fail("FRAME and EXPLORE must be satisfied before entering BUILD.");
      }
      const workersById = new Map<string, ThreadWorkflowWorker>(
        state.workers.map((worker) => [worker.workerId, worker]),
      );
      for (const worker of op.workers ?? []) {
        workersById.set(worker.workerId, {
          workerId: worker.workerId,
          scope: worker.scope,
          ...(worker.role === undefined ? {} : { role: worker.role }),
          status: worker.status,
          ownerRunId: worker.ownerRunId === undefined ? ownerRunId : worker.ownerRunId,
          updatedAt: nowIso,
        });
      }
      return Result.succeed({
        ...state,
        stage: "BUILD",
        ownerRunId,
        deliverable: op.deliverable,
        workers: [...workersById.values()],
        satisfiedStages: addSatisfiedStages(state.satisfiedStages, ["BUILD"]),
        updatedAt: nowIso,
      });
    }

    case "prove": {
      if (state === null) {
        return Result.fail("Cannot enter PROVE before FRAME.");
      }
      if (state.stage === "BLOCKED") {
        return Result.fail("Workflow is BLOCKED; resume before entering PROVE.");
      }
      if (!state.satisfiedStages.includes("FRAME") || !state.satisfiedStages.includes("EXPLORE")) {
        return Result.fail("FRAME and EXPLORE must be satisfied before entering PROVE.");
      }
      if (!state.planOnly && !state.satisfiedStages.includes("BUILD")) {
        return Result.fail("BUILD must be satisfied before entering PROVE (unless planOnly).");
      }
      if (op.evidence.length === 0) {
        return Result.fail("PROVE requires at least one acceptance check evidence entry.");
      }
      const checkIds = new Set(state.acceptanceChecks.map((check) => check.id));
      for (const item of op.evidence) {
        if (!checkIds.has(item.checkId)) {
          return Result.fail(`Unknown acceptance check id: ${item.checkId}.`);
        }
      }
      const updatesById = new Map(op.evidence.map((item) => [item.checkId, item]));
      const acceptanceChecks = state.acceptanceChecks.map((check) => {
        const update = updatesById.get(check.id);
        if (update === undefined) return check;
        return {
          ...check,
          status: update.status,
          evidence: update.evidence,
          owner: update.owner === undefined ? check.owner : update.owner,
          verifiedAt: nowIso,
          verifiedByRunId: ownerRunId,
          verifiedRound: state.repairRound,
        };
      });
      return Result.succeed({
        ...state,
        stage: "PROVE",
        ownerRunId,
        acceptanceChecks,
        satisfiedStages: addSatisfiedStages(state.satisfiedStages, ["PROVE"]),
        updatedAt: nowIso,
      });
    }

    case "review": {
      if (state === null) {
        return Result.fail("Cannot submit review findings before workflow starts.");
      }
      if (state.stage === "BLOCKED") {
        return Result.fail("Workflow is BLOCKED; resume before submitting review findings.");
      }
      if (state.stage === "DONE") {
        return Result.fail("Workflow is already DONE.");
      }
      if (op.findings.length === 0) {
        return Result.fail("Review requires at least one finding.");
      }
      const checkIds = new Set(state.acceptanceChecks.map((check) => check.id));
      const blockingInputs = op.findings.filter((finding) =>
        isBlockingWorkflowFindingCategory(finding.category),
      );
      const affectedCheckIds = new Set<string>();
      for (const finding of blockingInputs) {
        for (const checkId of finding.affectedCheckIds ?? []) {
          if (!checkIds.has(checkId)) {
            return Result.fail(
              `Blocking finding ${finding.id} references unknown check ${checkId}.`,
            );
          }
          affectedCheckIds.add(checkId);
        }
      }
      const nextRepairRound = blockingInputs.length > 0 ? state.repairRound + 1 : state.repairRound;
      const recordedFindings: Array<ThreadWorkflowFinding> = op.findings.map((finding) => ({
        id: finding.id,
        summary: finding.summary,
        category: finding.category,
        blocking: isBlockingWorkflowFindingCategory(finding.category),
        affectedCheckIds: [...(finding.affectedCheckIds ?? [])],
        recordedAt: nowIso,
        repairRound: nextRepairRound,
      }));
      if (blockingInputs.length === 0) {
        // Non-blocking suggestions/cleanups never reopen work or clear check evidence.
        return Result.succeed({
          ...state,
          ownerRunId,
          findings: [...state.findings, ...recordedFindings],
          updatedAt: nowIso,
        });
      }
      const hasDesignInvalidation = blockingInputs.some(
        (finding) => finding.category === "design_invalidation",
      );
      const targetStage: ThreadWorkflowCoreStage = hasDesignInvalidation ? "EXPLORE" : "BUILD";
      const invalidatedStages: ReadonlyArray<ThreadWorkflowCoreStage> = hasDesignInvalidation
        ? ["EXPLORE", "BUILD", "PROVE"]
        : ["BUILD", "PROVE"];
      const acceptanceChecks = state.acceptanceChecks.map((check) => {
        if (!affectedCheckIds.has(check.id)) {
          return check;
        }
        return {
          ...check,
          status: "pending" as const,
          evidence: null,
          verifiedAt: null,
          verifiedByRunId: null,
          verifiedRound: null,
        };
      });
      return Result.succeed({
        ...state,
        stage: targetStage,
        ownerRunId,
        repairRound: nextRepairRound,
        acceptanceChecks,
        satisfiedStages: removeSatisfiedStages(state.satisfiedStages, invalidatedStages),
        findings: [...state.findings, ...recordedFindings],
        updatedAt: nowIso,
      });
    }

    case "block": {
      if (state === null) {
        return Result.fail("Cannot enter BLOCKED before workflow starts.");
      }
      if (state.stage === "DONE") {
        return Result.fail("Cannot block a workflow that is already DONE.");
      }
      const interruptedStage: ThreadWorkflowCoreStage =
        state.stage === "BLOCKED" ? (state.interruptedStage ?? "FRAME") : state.stage;
      return Result.succeed({
        ...state,
        stage: "BLOCKED",
        interruptedStage,
        ownerRunId,
        blocker: {
          reason: op.reason,
          resumeCondition: op.resumeCondition,
          blockedAt: nowIso,
        },
        updatedAt: nowIso,
      });
    }

    case "resume": {
      if (state === null) {
        return Result.fail("Cannot resume before workflow starts.");
      }
      if (state.stage === "BLOCKED") {
        return Result.succeed({
          ...state,
          stage: state.interruptedStage ?? "FRAME",
          interruptedStage: null,
          blocker: null,
          ownerRunId,
          updatedAt: nowIso,
        });
      }
      // Reconnecting after main run interruption preserves stage, scope, owners, and evidence.
      return Result.succeed({
        ...state,
        ownerRunId,
        updatedAt: nowIso,
      });
    }

    case "complete": {
      if (state === null) {
        return Result.fail("Cannot complete before workflow starts.");
      }
      if (state.stage === "BLOCKED") {
        return Result.fail("Workflow is BLOCKED; resume and prove checks before completing.");
      }
      if (
        !state.satisfiedStages.includes("FRAME") ||
        !state.satisfiedStages.includes("EXPLORE") ||
        !state.satisfiedStages.includes("PROVE")
      ) {
        return Result.fail("FRAME, EXPLORE, and PROVE must be satisfied before entering DONE.");
      }
      if (!state.planOnly && !state.satisfiedStages.includes("BUILD")) {
        return Result.fail("BUILD must be satisfied before entering DONE (unless planOnly).");
      }
      if (state.acceptanceChecks.length === 0) {
        return Result.fail("Cannot complete without acceptance checks.");
      }
      const missingRequired = state.acceptanceChecks.filter(
        (check) =>
          check.required &&
          (check.status !== "passed" ||
            check.evidence === null ||
            check.evidence.trim().length === 0),
      );
      if (missingRequired.length > 0) {
        return Result.fail(
          `Cannot enter DONE; required acceptance check(s) lack passing evidence: ${missingRequired
            .map((check) => check.id)
            .join(", ")}.`,
        );
      }
      return Result.succeed({
        ...state,
        stage: "DONE",
        interruptedStage: null,
        blocker: null,
        ownerRunId,
        updatedAt: nowIso,
      });
    }
  }
}

export function decideThreadWorkflowCommand(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  readonly command: ThreadWorkflowPhaseCommand;
  readonly now: DateTime.Utc;
}): Result.Result<OrchestrationV2AppThread, string> {
  if (input.thread.deletedAt !== null) {
    return Result.fail(`Thread ${input.thread.id} is deleted.`);
  }
  const authority = deriveWorkflowAuthority(input.runs);
  const nextState = decideThreadWorkflowState({
    current: input.thread.workflowState,
    operation: input.command.operation,
    authority,
    actorRunId: input.command.actorRunId,
    actorRole: input.command.actorRole,
    now: input.now,
  });
  if (Result.isFailure(nextState)) {
    return Result.fail(nextState.failure);
  }
  return Result.succeed({
    ...input.thread,
    workflowState: nextState.success,
    updatedAt: input.now,
  });
}
