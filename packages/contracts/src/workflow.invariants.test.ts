import { assert, describe, expect, it } from "@effect/vitest";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { RunId } from "./baseSchemas.ts";
import {
  TokenSaverAccountingSummary,
  unavailableTokenSaverAccounting,
  zeroTokenSaverAccounting,
} from "./tokenSaver.ts";
import {
  applyWorkflowRunsUpdate,
  isBlockingWorkflowFindingCategory,
  ThreadWorkflowState,
  ThreadWorkflowSummary,
  threadWorkflowSummary,
  workflowQuestionKey,
  type ThreadWorkflowAcceptanceCheck,
  type ThreadWorkflowActorRole,
  type ThreadWorkflowCoreStage,
  type ThreadWorkflowFinding,
  type ThreadWorkflowPhaseOperation,
  type ThreadWorkflowWorker,
  WorkflowRunsChange,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunsSnapshot,
} from "./workflow.ts";

const FIXED_NOW = "2026-12-09T20:00:00.000Z";
const R1 = RunId.make("run:inv-r1");
const R2 = RunId.make("run:inv-r2");
const R3 = RunId.make("run:inv-r3");

const CORE_STAGE_ORDER: ReadonlyArray<ThreadWorkflowCoreStage> = [
  "FRAME",
  "EXPLORE",
  "BUILD",
  "PROVE",
];

type ModelRunStatus =
  | "queued"
  | "preparing"
  | "starting"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "interrupted"
  | "cancelled";

const ACTIVE_MAIN_RUN_STATUSES = new Set<ModelRunStatus>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

interface ModelRun {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status: ModelRunStatus;
}

interface WorkflowAuthority {
  readonly currentMainRunId: RunId | null;
  readonly inactiveRunIds: ReadonlySet<RunId>;
  readonly hasRuns: boolean;
}

function deriveAuthority(runs: ReadonlyArray<ModelRun>): WorkflowAuthority {
  let current: ModelRun | null = null;
  for (const run of runs) {
    if (!ACTIVE_MAIN_RUN_STATUSES.has(run.status)) continue;
    if (current === null || run.ordinal > current.ordinal) {
      current = run;
    }
  }
  const inactiveRunIds = new Set<RunId>();
  for (const run of runs) {
    if (current === null || run.id !== current.id) {
      inactiveRunIds.add(run.id);
    }
  }
  return {
    currentMainRunId: current?.id ?? null,
    inactiveRunIds,
    hasRuns: runs.length > 0,
  };
}

function resolveAuthoritativeOwner(input: {
  readonly authority: WorkflowAuthority;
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
      return Result.fail(`Superseded or inactive run ${actorRunId} cannot advance.`);
    }
    if (authority.currentMainRunId !== null && actorRunId !== authority.currentMainRunId) {
      return Result.fail(`Run ${actorRunId} is not the current main run.`);
    }
    if (authority.hasRuns && authority.currentMainRunId === null) {
      return Result.fail(`No active main run is attached; run ${actorRunId} cannot advance.`);
    }
    return Result.succeed(actorRunId);
  }
  if (actorRole === "main") {
    if (authority.currentMainRunId !== null) {
      return Result.succeed(authority.currentMainRunId);
    }
    if (authority.hasRuns && action !== "set_auto") {
      return Result.fail("No active main run is attached.");
    }
    return Result.succeed(state?.ownerRunId ?? null);
  }
  return Result.succeed(authority.currentMainRunId ?? state?.ownerRunId ?? null);
}

function addStages(
  existing: ReadonlyArray<ThreadWorkflowCoreStage>,
  toAdd: ReadonlyArray<ThreadWorkflowCoreStage>,
): Array<ThreadWorkflowCoreStage> {
  const set = new Set<ThreadWorkflowCoreStage>(existing);
  for (const s of toAdd) set.add(s);
  return CORE_STAGE_ORDER.filter((s) => set.has(s));
}

function removeStages(
  existing: ReadonlyArray<ThreadWorkflowCoreStage>,
  toRemove: ReadonlyArray<ThreadWorkflowCoreStage>,
): Array<ThreadWorkflowCoreStage> {
  const drop = new Set<ThreadWorkflowCoreStage>(toRemove);
  return existing.filter((s) => !drop.has(s));
}

function createInitialState(ownerRunId: RunId | null, auto = true): ThreadWorkflowState {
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
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
  };
}

/**
 * Contract-level reference transition model for ThreadWorkflowState
 * (includes INV-B1 BLOCKED frame guard and INV-D2 planOnly review routing).
 */
function stepWorkflowModel(input: {
  readonly current: ThreadWorkflowState | null;
  readonly operation: ThreadWorkflowPhaseOperation;
  readonly authority: WorkflowAuthority;
  readonly actorRunId?: RunId | undefined;
  readonly actorRole?: ThreadWorkflowActorRole | undefined;
}): Result.Result<ThreadWorkflowState, string> {
  const state = input.current;
  const ownerRes = resolveAuthoritativeOwner({
    authority: input.authority,
    actorRunId: input.actorRunId,
    actorRole: input.actorRole,
    state,
    action: input.operation.action,
  });
  if (Result.isFailure(ownerRes)) {
    return Result.fail(ownerRes.failure);
  }
  const ownerRunId = ownerRes.success;
  const op = input.operation;

  switch (op.action) {
    case "set_assistant_mode":
      if (!state) return Result.fail("Cannot set assistant mode before workflow starts.");
      return Result.succeed({ ...state, assistantMode: op.assistantMode, updatedAt: FIXED_NOW });
    case "set_auto": {
      const base = state ?? createInitialState(ownerRunId, op.auto);
      return Result.succeed({ ...base, auto: op.auto, ownerRunId, updatedAt: FIXED_NOW });
    }
    case "accept_plan": {
      const base = state ?? createInitialState(ownerRunId, true);
      const covered = addStages([], op.plan.coveredStages);
      const nextPlans = [
        ...base.acceptedPlans.filter((p) => p.planId !== op.plan.planId),
        {
          planId: op.plan.planId,
          ...(op.plan.summary === undefined ? {} : { summary: op.plan.summary }),
          coveredStages: covered,
          acceptedAt: FIXED_NOW,
        },
      ];
      return Result.succeed({
        ...base,
        ownerRunId,
        acceptedPlans: nextPlans,
        satisfiedStages: addStages(base.satisfiedStages, covered),
        updatedAt: FIXED_NOW,
      });
    }
    case "frame": {
      if (state !== null && state.stage === "BLOCKED") {
        return Result.fail("Workflow is BLOCKED; resume before re-framing.");
      }
      if (op.acceptanceChecks.length === 0) {
        return Result.fail("FRAME requires at least one acceptance check.");
      }
      const seen = new Set<string>();
      for (const c of op.acceptanceChecks) {
        if (seen.has(c.id)) return Result.fail(`Duplicate check id: ${c.id}`);
        seen.add(c.id);
      }
      const base = state ?? createInitialState(ownerRunId, op.auto ?? true);
      const priorById = new Map(base.acceptanceChecks.map((c) => [c.id, c]));
      const acceptanceChecks: Array<ThreadWorkflowAcceptanceCheck> = op.acceptanceChecks.map(
        (c) => {
          const prior = priorById.get(c.id);
          if (prior !== undefined && prior.description === c.description) {
            return {
              ...prior,
              required: c.required ?? true,
              owner: c.owner === undefined ? prior.owner : c.owner,
            };
          }
          return {
            id: c.id,
            description: c.description,
            required: c.required ?? true,
            status: "pending",
            owner: c.owner ?? null,
            evidence: null,
            verifiedAt: null,
            verifiedByRunId: null,
            verifiedRound: null,
          };
        },
      );
      return Result.succeed({
        ...base,
        stage: "FRAME",
        interruptedStage: null,
        blocker: null,
        auto: op.auto ?? base.auto,
        ...(op.assistantMode ? { assistantMode: op.assistantMode } : {}),
        planOnly: op.planOnly ?? base.planOnly,
        ownerRunId,
        outcome: op.outcome,
        scope: op.scope,
        acceptanceChecks,
        satisfiedStages: addStages(base.satisfiedStages, ["FRAME"]),
        updatedAt: FIXED_NOW,
      });
    }
    case "explore": {
      if (state === null) return Result.fail("Cannot enter EXPLORE before FRAME.");
      if (state.stage === "BLOCKED") return Result.fail("Workflow is BLOCKED.");
      if (!state.satisfiedStages.includes("FRAME")) return Result.fail("FRAME not satisfied.");
      if (op.observations.length === 0) return Result.fail("EXPLORE requires observations.");
      return Result.succeed({
        ...state,
        stage: "EXPLORE",
        ownerRunId,
        designDecision: op.designDecision,
        observations: [...op.observations],
        satisfiedStages: addStages(state.satisfiedStages, ["EXPLORE"]),
        updatedAt: FIXED_NOW,
      });
    }
    case "build": {
      if (state === null) return Result.fail("Cannot enter BUILD before FRAME/EXPLORE.");
      if (state.stage === "BLOCKED") return Result.fail("Workflow is BLOCKED.");
      if (!state.satisfiedStages.includes("FRAME") || !state.satisfiedStages.includes("EXPLORE")) {
        return Result.fail("FRAME and EXPLORE must be satisfied.");
      }
      const workersById = new Map<string, ThreadWorkflowWorker>(
        state.workers.map((w) => [w.workerId, w]),
      );
      for (const w of op.workers ?? []) {
        workersById.set(w.workerId, {
          workerId: w.workerId,
          scope: w.scope,
          ...(w.role === undefined ? {} : { role: w.role }),
          status: w.status,
          ownerRunId: w.ownerRunId === undefined ? ownerRunId : w.ownerRunId,
          updatedAt: FIXED_NOW,
        });
      }
      return Result.succeed({
        ...state,
        stage: "BUILD",
        ownerRunId,
        deliverable: op.deliverable,
        workers: [...workersById.values()],
        satisfiedStages: addStages(state.satisfiedStages, ["BUILD"]),
        updatedAt: FIXED_NOW,
      });
    }
    case "prove": {
      if (state === null) return Result.fail("Cannot enter PROVE before FRAME.");
      if (state.stage === "BLOCKED") return Result.fail("Workflow is BLOCKED.");
      if (!state.satisfiedStages.includes("FRAME") || !state.satisfiedStages.includes("EXPLORE")) {
        return Result.fail("FRAME and EXPLORE must be satisfied.");
      }
      if (!state.planOnly && !state.satisfiedStages.includes("BUILD")) {
        return Result.fail("BUILD must be satisfied unless planOnly.");
      }
      if (op.evidence.length === 0) return Result.fail("PROVE requires evidence.");
      const checkIds = new Set(state.acceptanceChecks.map((c) => c.id));
      for (const item of op.evidence) {
        if (!checkIds.has(item.checkId)) return Result.fail(`Unknown check: ${item.checkId}`);
      }
      const byId = new Map(op.evidence.map((e) => [e.checkId, e]));
      const acceptanceChecks = state.acceptanceChecks.map((c) => {
        const u = byId.get(c.id);
        if (u === undefined) return c;
        return {
          ...c,
          status: u.status,
          evidence: u.evidence,
          owner: u.owner === undefined ? c.owner : u.owner,
          verifiedAt: FIXED_NOW,
          verifiedByRunId: ownerRunId,
          verifiedRound: state.repairRound,
        };
      });
      return Result.succeed({
        ...state,
        stage: "PROVE",
        ownerRunId,
        acceptanceChecks,
        satisfiedStages: addStages(state.satisfiedStages, ["PROVE"]),
        updatedAt: FIXED_NOW,
      });
    }
    case "review": {
      if (state === null) return Result.fail("Cannot review before start.");
      if (state.stage === "BLOCKED") return Result.fail("Workflow is BLOCKED.");
      if (state.stage === "DONE") return Result.fail("Workflow is already DONE.");
      if (op.findings.length === 0) return Result.fail("Review requires at least one finding.");
      const checkIds = new Set(state.acceptanceChecks.map((c) => c.id));
      const blocking = op.findings.filter((f) => isBlockingWorkflowFindingCategory(f.category));
      const affected = new Set<string>();
      for (const f of blocking) {
        for (const cid of f.affectedCheckIds ?? []) {
          if (!checkIds.has(cid)) return Result.fail(`Unknown check ${cid}`);
          affected.add(cid);
        }
      }
      const nextRepairRound = blocking.length > 0 ? state.repairRound + 1 : state.repairRound;
      const recorded: Array<ThreadWorkflowFinding> = op.findings.map((f) => ({
        id: f.id,
        summary: f.summary,
        category: f.category,
        blocking: isBlockingWorkflowFindingCategory(f.category),
        affectedCheckIds: [...(f.affectedCheckIds ?? [])],
        recordedAt: FIXED_NOW,
        repairRound: nextRepairRound,
      }));
      if (blocking.length === 0) {
        return Result.succeed({
          ...state,
          ownerRunId,
          findings: [...state.findings, ...recorded],
          updatedAt: FIXED_NOW,
        });
      }
      const hasDesignInvalidation = blocking.some((f) => f.category === "design_invalidation");
      const targetStage: ThreadWorkflowCoreStage =
        hasDesignInvalidation || state.planOnly ? "EXPLORE" : "BUILD";
      const invalidated: ReadonlyArray<ThreadWorkflowCoreStage> =
        hasDesignInvalidation || state.planOnly
          ? ["EXPLORE", "BUILD", "PROVE"]
          : ["BUILD", "PROVE"];
      const acceptanceChecks = state.acceptanceChecks.map((c) =>
        affected.has(c.id)
          ? {
              ...c,
              status: "pending" as const,
              evidence: null,
              verifiedAt: null,
              verifiedByRunId: null,
              verifiedRound: null,
            }
          : c,
      );
      return Result.succeed({
        ...state,
        stage: targetStage,
        ownerRunId,
        repairRound: nextRepairRound,
        acceptanceChecks,
        satisfiedStages: removeStages(state.satisfiedStages, invalidated),
        findings: [...state.findings, ...recorded],
        updatedAt: FIXED_NOW,
      });
    }
    case "block": {
      if (state === null) return Result.fail("Cannot block before start.");
      if (state.stage === "DONE") return Result.fail("Cannot block DONE workflow.");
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
          blockedAt: FIXED_NOW,
        },
        updatedAt: FIXED_NOW,
      });
    }
    case "resume": {
      if (state === null) return Result.fail("Cannot resume before start.");
      if (state.stage === "BLOCKED") {
        return Result.succeed({
          ...state,
          stage: state.interruptedStage ?? "FRAME",
          interruptedStage: null,
          blocker: null,
          ownerRunId,
          updatedAt: FIXED_NOW,
        });
      }
      return Result.succeed({ ...state, ownerRunId, updatedAt: FIXED_NOW });
    }
    case "complete": {
      if (state === null) return Result.fail("Cannot complete before start.");
      if (state.stage === "BLOCKED") return Result.fail("Workflow is BLOCKED.");
      if (
        !state.satisfiedStages.includes("FRAME") ||
        !state.satisfiedStages.includes("EXPLORE") ||
        !state.satisfiedStages.includes("PROVE")
      ) {
        return Result.fail("FRAME, EXPLORE, and PROVE must be satisfied.");
      }
      if (!state.planOnly && !state.satisfiedStages.includes("BUILD")) {
        return Result.fail("BUILD must be satisfied unless planOnly.");
      }
      if (state.acceptanceChecks.length === 0) {
        return Result.fail("Cannot complete without acceptance checks.");
      }
      const missing = state.acceptanceChecks.filter(
        (c) =>
          c.required && (c.status !== "passed" || c.evidence === null || c.evidence.trim() === ""),
      );
      if (missing.length > 0) {
        return Result.fail(`Missing required evidence: ${missing.map((c) => c.id).join(", ")}`);
      }
      return Result.succeed({
        ...state,
        stage: "DONE",
        interruptedStage: null,
        blocker: null,
        ownerRunId,
        updatedAt: FIXED_NOW,
      });
    }
  }
}

/** Human-visible 1-based display round formula (INV-R2). */
function resolveDisplayRound(repairRound: number): number {
  if (!Number.isFinite(repairRound)) return 1;
  return Math.max(1, Math.floor(repairRound) + 1);
}

const decodeWorkflowState = Schema.decodeUnknownSync(ThreadWorkflowState);
const decodeWorkflowSummary = Schema.decodeUnknownSync(ThreadWorkflowSummary);
const decodeTokenSaverSummary = Schema.decodeUnknownSync(TokenSaverAccountingSummary);

function assertSummaryConsistency(state: ThreadWorkflowState): void {
  const decodedState = decodeWorkflowState(state);
  const summary = threadWorkflowSummary(decodedState);
  assert.isDefined(summary);
  const decodedSummary = decodeWorkflowSummary(summary);

  const expectedPassed = state.acceptanceChecks.filter((c) => c.status === "passed").length;
  const expectedOpen = state.acceptanceChecks.filter((c) => c.status !== "passed");
  expect(decodedSummary.passedCheckCount).toBe(expectedPassed);
  expect(decodedSummary.openCheckCount).toBe(expectedOpen.length);
  expect(decodedSummary.passedCheckCount + decodedSummary.openCheckCount).toBe(
    decodedSummary.totalCheckCount,
  );
  expect(decodedSummary.totalCheckCount).toBe(state.acceptanceChecks.length);
  expect(decodedSummary.openCheck).toEqual(expectedOpen[0] ?? null);
  expect(decodedSummary.currentTask).toBe(state.deliverable ?? state.outcome);
  expect(decodedSummary.stage).toBe(state.stage);
  expect(decodedSummary.interruptedStage).toBe(state.interruptedStage);
  expect(decodedSummary.repairRound).toBe(state.repairRound);
  expect(decodedSummary.planOnly).toBe(state.planOnly);
  expect(decodedSummary.ownerRunId).toBe(state.ownerRunId);
  expect(decodedSummary.blocker).toEqual(state.blocker);

  const cancelled = state.workers.filter((w) => w.status === "cancelled").length;
  expect(
    decodedSummary.workerCounts.active +
      decodedSummary.workerCounts.completed +
      decodedSummary.workerCounts.blocked +
      cancelled,
  ).toBe(decodedSummary.workerCounts.total);
  expect(decodedSummary.workerCounts.total).toBe(state.workers.length);
}

function assertStateInvariants(state: ThreadWorkflowState): void {
  // INV-R1 & INV-R2: repairRound >= 0 and displayRound >= 1 (never Round 0)
  expect(Number.isInteger(state.repairRound)).toBe(true);
  expect(state.repairRound).toBeGreaterThanOrEqual(0);
  const displayRound = resolveDisplayRound(state.repairRound);
  expect(displayRound).toBeGreaterThanOrEqual(1);
  expect(displayRound).toBe(state.repairRound + 1);
  expect(`Round ${displayRound}`).not.toBe("Round 0");

  // INV-D1: DONE completeness & evidence soundness
  if (state.stage === "DONE") {
    expect(state.satisfiedStages).toContain("FRAME");
    expect(state.satisfiedStages).toContain("EXPLORE");
    expect(state.satisfiedStages).toContain("PROVE");
    if (!state.planOnly) {
      expect(state.satisfiedStages).toContain("BUILD");
    }
    expect(state.acceptanceChecks.length).toBeGreaterThan(0);
    for (const check of state.acceptanceChecks) {
      if (check.required) {
        expect(check.status).toBe("passed");
        expect(check.evidence).not.toBeNull();
        expect(check.evidence!.trim().length).toBeGreaterThan(0);
      }
    }
    expect(state.interruptedStage).toBeNull();
    expect(state.blocker).toBeNull();
  }

  // INV-D2: planOnly never enters BUILD stage
  if (state.planOnly) {
    expect(state.stage).not.toBe("BUILD");
  }

  // INV-B1: BLOCKED always has non-null interruptedStage and blocker
  if (state.stage === "BLOCKED") {
    expect(state.interruptedStage).not.toBeNull();
    expect(state.blocker).not.toBeNull();
  }

  // INV-D3: summary consistency & schema validity
  assertSummaryConsistency(state);
}

describe("Workflow State Machine Bounded Exhaustive Invariant Proofs", () => {
  it("INV-W1/W2/W3: exhaustive authority matrix across run statuses and ordinals", () => {
    const statuses: ReadonlyArray<ModelRunStatus> = [
      "queued",
      "preparing",
      "starting",
      "running",
      "waiting",
      "completed",
      "failed",
      "interrupted",
      "cancelled",
    ];
    let checked = 0;

    for (const s1 of statuses) {
      for (const s2 of statuses) {
        const runs: ReadonlyArray<ModelRun> = [
          { id: R1, ordinal: 1, status: s1 },
          { id: R2, ordinal: 2, status: s2 },
        ];
        const auth = deriveAuthority(runs);
        const r1Active = ACTIVE_MAIN_RUN_STATUSES.has(s1);
        const r2Active = ACTIVE_MAIN_RUN_STATUSES.has(s2);
        const expectedMain = r2Active ? R2 : r1Active ? R1 : null;
        expect(auth.currentMainRunId).toBe(expectedMain);

        const op: ThreadWorkflowPhaseOperation = {
          action: "frame",
          outcome: "O",
          scope: "S",
          acceptanceChecks: [{ id: "c1", description: "Check 1", required: true }],
        };

        // INV-W1: child role is rejected in every run configuration
        for (const actorRunId of [undefined, R1, R2, R3] as const) {
          const childRes = stepWorkflowModel({
            current: null,
            operation: op,
            authority: auth,
            actorRole: "child",
            actorRunId,
          });
          assert.isTrue(Result.isFailure(childRes));
          checked += 1;
        }

        // INV-W2: only the highest-ordinal active run can advance with explicit actorRunId
        for (const actorRunId of [R1, R2, R3] as const) {
          const res = stepWorkflowModel({
            current: null,
            operation: op,
            authority: auth,
            actorRole: "main",
            actorRunId,
          });
          if (expectedMain !== null && actorRunId === expectedMain) {
            assert.isTrue(Result.isSuccess(res));
          } else {
            assert.isTrue(Result.isFailure(res));
          }
          checked += 1;
        }
      }
    }

    expect(checked).toBe(statuses.length * statuses.length * 7);
  });

  it("INV-W1..W3, INV-R1..R2, INV-D1..D3, INV-B1..B2: bounded BFS over reachable workflow state space", () => {
    const MAX_DEPTH = 7;
    const MAX_REPAIR_ROUND = 2;

    for (const planOnly of [false, true]) {
      interface Node {
        readonly state: ThreadWorkflowState | null;
        readonly r1Status: "running" | "interrupted";
        readonly r2Status: "absent" | "running";
        readonly depth: number;
      }

      const keyOf = (n: Node): string => {
        const s = n.state;
        if (s === null) return `${planOnly}|${n.r1Status}|${n.r2Status}|null`;
        const checks = s.acceptanceChecks
          .map((c) => `${c.id}:${c.status}:${c.evidence !== null}`)
          .join(",");
        return `${planOnly}|${n.r1Status}|${n.r2Status}|${s.stage}|${s.interruptedStage}|${s.repairRound}|${s.ownerRunId}|${s.satisfiedStages.join(",")}|${checks}`;
      };

      const initial: Node = {
        state: null,
        r1Status: "running",
        r2Status: "absent",
        depth: 0,
      };
      const visited = new Set<string>([keyOf(initial)]);
      const queue: Array<Node> = [initial];

      let explored = 0;
      let transitions = 0;
      let reachedDone = false;
      let reachedBlockedStages = new Set<ThreadWorkflowCoreStage>();

      const candidateOps = (s: ThreadWorkflowState | null): Array<ThreadWorkflowPhaseOperation> => [
        {
          action: "frame",
          outcome: "Deliver verified workflow",
          scope: "contracts",
          planOnly,
          acceptanceChecks: [
            { id: "c1", description: "Required check 1", required: true },
            { id: "c2", description: "Optional check 2", required: false },
          ],
        },
        {
          action: "explore",
          designDecision: "Bounded BFS proof",
          observations: ["State space is finite under depth bound"],
        },
        ...(planOnly
          ? []
          : [
              {
                action: "build" as const,
                deliverable: "Implemented contracts",
                workers: [{ workerId: "w1", scope: "contracts", status: "completed" as const }],
              },
            ]),
        {
          action: "prove",
          evidence: [{ checkId: "c1", status: "passed", evidence: "proof-c1" }],
        },
        {
          action: "prove",
          evidence: [{ checkId: "c1", status: "failed", evidence: "failed-c1" }],
        },
        {
          action: "review",
          findings: [
            {
              id: "f-nb",
              summary: "Minor style note",
              category: "suggestion",
              affectedCheckIds: [],
            },
          ],
        },
        ...(s !== null && s.repairRound < MAX_REPAIR_ROUND
          ? [
              {
                action: "review" as const,
                findings: [
                  {
                    id: `f-blk-${s.repairRound}`,
                    summary: "Failed requirement",
                    category: "failed_requirement" as const,
                    affectedCheckIds: ["c1"],
                  },
                ],
              },
              {
                action: "review" as const,
                findings: [
                  {
                    id: `f-des-${s.repairRound}`,
                    summary: "Design invalidated",
                    category: "design_invalidation" as const,
                    affectedCheckIds: ["c1"],
                  },
                ],
              },
            ]
          : []),
        {
          action: "block",
          reason: "Waiting for decision",
          resumeCondition: "Human confirms",
        },
        { action: "resume" },
        { action: "complete" },
      ];

      while (queue.length > 0) {
        const node = queue.shift()!;
        explored += 1;
        if (node.state !== null) {
          assertStateInvariants(node.state);
          if (node.state.stage === "DONE") reachedDone = true;
          if (node.state.stage === "BLOCKED" && node.state.interruptedStage !== null) {
            reachedBlockedStages.add(node.state.interruptedStage);
          }
        }

        const runs: Array<ModelRun> = [{ id: R1, ordinal: 1, status: node.r1Status }];
        if (node.r2Status === "running") {
          runs.push({ id: R2, ordinal: 2, status: "running" });
        }
        const auth = deriveAuthority(runs);
        const activeRunId = auth.currentMainRunId;
        const ops = candidateOps(node.state);

        // INV-W1: child role rejected on EVERY op from EVERY reachable state
        for (const op of ops) {
          const childRes = stepWorkflowModel({
            current: node.state,
            operation: op,
            authority: auth,
            actorRole: "child",
            actorRunId: activeRunId ?? R1,
          });
          assert.isTrue(Result.isFailure(childRes));
          transitions += 1;
        }

        // INV-W2: superseded/interrupted R1 rejected from EVERY reachable state
        if (node.r1Status === "interrupted" || node.r2Status === "running") {
          for (const op of ops) {
            const staleRes = stepWorkflowModel({
              current: node.state,
              operation: op,
              authority: auth,
              actorRole: "main",
              actorRunId: R1,
            });
            assert.isTrue(Result.isFailure(staleRes));
            transitions += 1;
          }
        }

        // INV-B1: while BLOCKED, all stage-advancing ops MUST fail
        if (node.state !== null && node.state.stage === "BLOCKED" && activeRunId !== null) {
          for (const op of ops) {
            if (
              op.action === "frame" ||
              op.action === "explore" ||
              op.action === "build" ||
              op.action === "prove" ||
              op.action === "review" ||
              op.action === "complete"
            ) {
              const blockedRes = stepWorkflowModel({
                current: node.state,
                operation: op,
                authority: auth,
                actorRole: "main",
                actorRunId: activeRunId,
              });
              assert.isTrue(
                Result.isFailure(blockedRes),
                `INV-B1 violated: ${op.action} succeeded while BLOCKED`,
              );
              transitions += 1;
            }
          }
        }

        if (node.depth >= MAX_DEPTH) continue;

        const nextNodes: Array<Node> = [];

        // Active run executes every candidate operation
        if (activeRunId !== null) {
          for (const op of ops) {
            const res = stepWorkflowModel({
              current: node.state,
              operation: op,
              authority: auth,
              actorRole: "main",
              actorRunId: activeRunId,
            });
            transitions += 1;
            if (Result.isSuccess(res)) {
              const prev = node.state;
              const next = res.success;

              // INV-R1: repairRound monotonicity & exact increment rule
              if (prev !== null) {
                expect(next.repairRound).toBeGreaterThanOrEqual(prev.repairRound);
                const isBlockingReview =
                  op.action === "review" &&
                  op.findings.some((f) => isBlockingWorkflowFindingCategory(f.category));
                if (isBlockingReview) {
                  expect(next.repairRound).toBe(prev.repairRound + 1);
                } else {
                  expect(next.repairRound).toBe(prev.repairRound);
                }
                if (op.action === "review" && !isBlockingReview) {
                  expect(next.stage).toBe(prev.stage);
                  expect(next.satisfiedStages).toEqual(prev.satisfiedStages);
                  expect(next.acceptanceChecks).toEqual(prev.acceptanceChecks);
                }
                // INV-B2: resume from BLOCKED restores interruptedStage verbatim
                if (op.action === "resume" && prev.stage === "BLOCKED") {
                  expect(next.stage).toBe(prev.interruptedStage);
                  expect(next.interruptedStage).toBeNull();
                  expect(next.blocker).toBeNull();
                  expect(next.satisfiedStages).toEqual(prev.satisfiedStages);
                  expect(next.acceptanceChecks).toEqual(prev.acceptanceChecks);
                  expect(next.repairRound).toBe(prev.repairRound);
                }
                // INV-W3: resume from non-BLOCKED preserves stage/scope/workers/checks
                if (op.action === "resume" && prev.stage !== "BLOCKED") {
                  expect(next.ownerRunId).toBe(activeRunId);
                  expect(next.stage).toBe(prev.stage);
                  expect(next.scope).toBe(prev.scope);
                  expect(next.workers).toEqual(prev.workers);
                  expect(next.acceptanceChecks).toEqual(prev.acceptanceChecks);
                }
              }

              nextNodes.push({ ...node, state: next, depth: node.depth + 1 });
            }
          }
        }

        // Run lifecycle transitions: R1 interrupted -> R2 reconnects
        if (node.r1Status === "running") {
          nextNodes.push({ ...node, r1Status: "interrupted", depth: node.depth + 1 });
        }
        if (node.r1Status === "interrupted" && node.r2Status === "absent") {
          nextNodes.push({ ...node, r2Status: "running", depth: node.depth + 1 });
        }

        for (const next of nextNodes) {
          const k = keyOf(next);
          if (!visited.has(k)) {
            visited.add(k);
            queue.push(next);
          }
        }
      }

      expect(explored).toBeGreaterThan(50);
      expect(transitions).toBeGreaterThan(500);
      expect(reachedDone).toBe(true);
      expect(reachedBlockedStages.has("FRAME")).toBe(true);
      expect(reachedBlockedStages.has("EXPLORE")).toBe(true);
      if (!planOnly) {
        expect(reachedBlockedStages.has("BUILD")).toBe(true);
      }
      expect(reachedBlockedStages.has("PROVE")).toBe(true);
    }
  });

  it("INV-R2: human-visible display round is always >= 1 and never renders Round 0", () => {
    for (let r = -10; r <= 100; r += 1) {
      const display = resolveDisplayRound(r);
      expect(display).toBeGreaterThanOrEqual(1);
      expect(`Round ${display}`).not.toBe("Round 0");
      if (r >= 0) {
        expect(display).toBe(r + 1);
      }
    }
    expect(resolveDisplayRound(0)).toBe(1);
    expect(resolveDisplayRound(0.9)).toBe(1);
    expect(resolveDisplayRound(Number.NaN)).toBe(1);
    expect(resolveDisplayRound(Number.POSITIVE_INFINITY)).toBe(1);
    expect(resolveDisplayRound(Number.NEGATIVE_INFINITY)).toBe(1);
  });

  it("INV-D3: exhaustive threadWorkflowSummary consistency over check and worker status tuples", () => {
    expect(threadWorkflowSummary(null)).toBeUndefined();
    expect(threadWorkflowSummary(undefined)).toBeUndefined();

    const checkStatuses = ["pending", "passed", "failed"] as const;
    // Exhaustive 3^4 = 81 acceptance-check status combinations
    for (const s0 of checkStatuses) {
      for (const s1 of checkStatuses) {
        for (const s2 of checkStatuses) {
          for (const s3 of checkStatuses) {
            const state: ThreadWorkflowState = {
              ...createInitialState(R1),
              outcome: "Outcome A",
              deliverable: null,
              acceptanceChecks: [s0, s1, s2, s3].map((status, i) => ({
                id: `c${i}`,
                description: `Check ${i}`,
                required: i % 2 === 0,
                status,
                owner: null,
                evidence: status === "pending" ? null : `ev-${i}`,
                verifiedAt: status === "pending" ? null : FIXED_NOW,
                verifiedByRunId: status === "pending" ? null : R1,
                verifiedRound: status === "pending" ? null : 0,
              })),
            };
            assertSummaryConsistency(state);
          }
        }
      }
    }

    const workerStatuses = ["active", "completed", "blocked", "cancelled"] as const;
    // Exhaustive 4^3 = 64 worker status combinations
    for (const w0 of workerStatuses) {
      for (const w1 of workerStatuses) {
        for (const w2 of workerStatuses) {
          const state: ThreadWorkflowState = {
            ...createInitialState(R1),
            outcome: "Outcome A",
            deliverable: "Deliverable B",
            workers: [w0, w1, w2].map((status, i) => ({
              workerId: `w${i}`,
              scope: `scope-${i}`,
              status,
              ownerRunId: R1,
              updatedAt: FIXED_NOW,
            })),
          };
          assertSummaryConsistency(state);
        }
      }
    }
  });
});

describe("TokenSaver Accounting & Isolation Bounded Invariant Proofs", () => {
  interface JournalCandidate {
    readonly sessionId: string;
    readonly occurrenceId: string;
    readonly part: number;
    readonly digest: string;
    readonly hash: string;
    readonly originalTokens: number;
    readonly compressedTokens: number;
    readonly settled: "pending" | "confirmed" | "rejected";
  }

  interface TokenSaverModelState {
    readonly candidates: ReadonlyArray<JournalCandidate>;
    readonly hashOwners: ReadonlyArray<string>; // `${sessionId}:${hash}`
    readonly debitedRetrievals: ReadonlyArray<string>; // `${sessionId}:${hash}`
    readonly confirmedCount: number;
    readonly grossSavedTokens: number;
    readonly retrievedTokens: number;
    readonly rejectedCount: number;
    readonly retrievalSuccessCount: number;
    readonly retrievalDeniedCount: number;
    readonly binaryRetrieveCalls: number;
  }

  const EMPTY_MODEL: TokenSaverModelState = {
    candidates: [],
    hashOwners: [],
    debitedRetrievals: [],
    confirmedCount: 0,
    grossSavedTokens: 0,
    retrievedTokens: 0,
    rejectedCount: 0,
    retrievalSuccessCount: 0,
    retrievalDeniedCount: 0,
    binaryRetrieveCalls: 0,
  };

  function modelCompress(
    state: TokenSaverModelState,
    sessionId: string,
    occurrenceId: string,
    hash: string,
    digest: string,
    originalTokens: number,
    compressedTokens: number,
  ): TokenSaverModelState {
    const ownerKey = `${sessionId}:${hash}`;
    return {
      ...state,
      candidates: [
        ...state.candidates,
        {
          sessionId,
          occurrenceId,
          part: 0,
          digest,
          hash,
          originalTokens,
          compressedTokens,
          settled: "pending",
        },
      ],
      hashOwners: state.hashOwners.includes(ownerKey)
        ? state.hashOwners
        : [...state.hashOwners, ownerKey],
    };
  }

  function modelConfirm(
    state: TokenSaverModelState,
    sessionId: string,
    occurrenceId: string,
    deliveredDigest: string,
  ): TokenSaverModelState {
    let confirmedDelta = 0;
    let savedDelta = 0;
    let rejectedDelta = 0;
    const candidates = state.candidates.map((c) => {
      if (c.sessionId !== sessionId || c.occurrenceId !== occurrenceId || c.settled !== "pending") {
        return c;
      }
      if (c.digest === deliveredDigest) {
        confirmedDelta += 1;
        savedDelta += Math.max(0, c.originalTokens - c.compressedTokens);
        return { ...c, settled: "confirmed" as const };
      }
      rejectedDelta += 1;
      return { ...c, settled: "rejected" as const };
    });
    return {
      ...state,
      candidates,
      confirmedCount: state.confirmedCount + confirmedDelta,
      grossSavedTokens: state.grossSavedTokens + savedDelta,
      rejectedCount: state.rejectedCount + rejectedDelta,
    };
  }

  function modelRetrieve(
    state: TokenSaverModelState,
    sessionId: string,
    hash: string,
  ): { readonly state: TokenSaverModelState; readonly outcome: "ok" | "access_denied" } {
    const ownerKey = `${sessionId}:${hash}`;
    if (!state.hashOwners.includes(ownerKey)) {
      // INV-T3: ownership check fails BEFORE binary call
      return {
        state: { ...state, retrievalDeniedCount: state.retrievalDeniedCount + 1 },
        outcome: "access_denied",
      };
    }
    const alreadyDebited = state.debitedRetrievals.includes(ownerKey);
    const candidate = state.candidates.find((c) => c.sessionId === sessionId && c.hash === hash);
    const debit = alreadyDebited ? 0 : (candidate?.originalTokens ?? 0);
    return {
      state: {
        ...state,
        debitedRetrievals: alreadyDebited
          ? state.debitedRetrievals
          : [...state.debitedRetrievals, ownerKey],
        retrievedTokens: state.retrievedTokens + debit,
        retrievalSuccessCount: state.retrievalSuccessCount + (alreadyDebited ? 0 : 1),
        binaryRetrieveCalls: state.binaryRetrieveCalls + 1,
      },
      outcome: "ok",
    };
  }

  it("INV-T1/T2/T3: bounded BFS proves at-most-once credit, digest-mismatch zero credit, and session-scoped retrieval isolation", () => {
    const SESSION_A = "thread-a";
    const SESSION_B = "thread-b";
    const HASH_A = "aaaaaaaaaaaaaaaaaaaaaaaa";
    const DIGEST_GOOD = "digest-good";
    const DIGEST_BAD = "digest-tampered";
    const ORIG = 1000;
    const COMP = 250;
    const MAX_DEPTH = 6;

    const keyOf = (s: TokenSaverModelState) =>
      `${s.candidates.map((c) => `${c.occurrenceId}:${c.settled}`).join(",")}|${s.confirmedCount}|${s.grossSavedTokens}|${s.retrievedTokens}|${s.rejectedCount}|${s.debitedRetrievals.join(",")}`;

    // Start from compressed occurrence in SESSION_A
    const initial = modelCompress(EMPTY_MODEL, SESSION_A, "occ-1", HASH_A, DIGEST_GOOD, ORIG, COMP);
    const visited = new Set<string>([keyOf(initial)]);
    const queue: Array<{ readonly state: TokenSaverModelState; readonly depth: number }> = [
      { state: initial, depth: 0 },
    ];

    let explored = 0;

    while (queue.length > 0) {
      const { state, depth } = queue.shift()!;
      explored += 1;

      // INV-T1: at-most-once savings credit for occ-1
      expect(state.confirmedCount).toBeLessThanOrEqual(1);
      expect(state.grossSavedTokens).toBeLessThanOrEqual(ORIG - COMP);
      expect(state.grossSavedTokens).toBe(state.confirmedCount * (ORIG - COMP));

      // INV-T2: if occ-1 was rejected due to digest mismatch, credit MUST remain 0
      const occ = state.candidates[0]!;
      if (occ.settled === "rejected") {
        expect(state.confirmedCount).toBe(0);
        expect(state.grossSavedTokens).toBe(0);
        expect(state.rejectedCount).toBe(1);
      }

      // INV-T3: SESSION_B can NEVER retrieve HASH_A (and never triggers a binary call)
      const crossRetrieve = modelRetrieve(state, SESSION_B, HASH_A);
      expect(crossRetrieve.outcome).toBe("access_denied");
      expect(crossRetrieve.state.binaryRetrieveCalls).toBe(state.binaryRetrieveCalls);

      // INV-T3: at-most-once retrieval debit for (SESSION_A, HASH_A)
      expect(state.retrievedTokens).toBeLessThanOrEqual(ORIG);
      expect(state.retrievalSuccessCount).toBeLessThanOrEqual(1);

      if (depth >= MAX_DEPTH) continue;

      const nextStates: Array<TokenSaverModelState> = [
        // Confirm with matching digest (and replays)
        modelConfirm(state, SESSION_A, "occ-1", DIGEST_GOOD),
        // Confirm with mismatched digest
        modelConfirm(state, SESSION_A, "occ-1", DIGEST_BAD),
        // Confirm from foreign session (must be ignored)
        modelConfirm(state, SESSION_B, "occ-1", DIGEST_GOOD),
        // Same-session retrieve (and replays)
        modelRetrieve(state, SESSION_A, HASH_A).state,
      ];

      for (const next of nextStates) {
        const k = keyOf(next);
        if (!visited.has(k)) {
          visited.add(k);
          queue.push({ state: next, depth: depth + 1 });
        }
      }
    }

    expect(explored).toBeGreaterThanOrEqual(6);
  });

  it("INV-T4: measured-zero and unavailable TokenSaver summaries are strictly disjoint and schema-valid", () => {
    const unavailable = decodeTokenSaverSummary(unavailableTokenSaverAccounting("binary missing"));
    const zero = decodeTokenSaverSummary(zeroTokenSaverAccounting());

    expect(unavailable.status).toBe("unavailable");
    expect(unavailable.netSavedTokens).toBeNull();
    expect(unavailable.complete).toBe(false);
    expect(unavailable.unavailableReason).toBe("binary missing");

    expect(zero.status).toBe("available");
    expect(zero.netSavedTokens).toBe(0);
    expect(zero.complete).toBe(true);
    expect(zero.unavailableReason).toBeNull();

    // Disjointness predicate
    expect(unavailable.status).not.toBe(zero.status);
    expect(unavailable.netSavedTokens).not.toBe(zero.netSavedTokens);

    // Available summaries with positive, zero, and negative net savings all decode cleanly
    for (const [gross, retrieved] of [
      [0, 0],
      [500, 0],
      [500, 500],
      [500, 800],
    ] as const) {
      const summary = decodeTokenSaverSummary({
        ...zero,
        confirmedCount: gross > 0 ? 1 : 0,
        grossSavedTokens: gross,
        retrievedTokens: retrieved,
        netSavedTokens: gross - retrieved,
      });
      expect(summary.status).toBe("available");
      expect(summary.netSavedTokens).toBe(gross - retrieved);
      expect(summary.netSavedTokens).not.toBeNull();
    }
  });
});

describe("WorkflowRunsSnapshot Delta Merge Invariants (INV-S1)", () => {
  const makeRun = (
    runId: string,
    startedAt: string,
    status: WorkflowRun["status"] = "running",
  ): WorkflowRun => ({
    runId,
    workflow: "wf",
    version: 1,
    title: `Run ${runId}`,
    status,
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt,
    updatedAt: startedAt,
    endedAt: null,
  });

  const makeQuestion = (runId: string, name: string, askedAt: string): WorkflowQuestion => ({
    runId,
    name,
    request: { title: name },
    askedAt,
    thread: null,
  });

  it("INV-S1: maintains newest-first run order, ascending question order, and removal/closure soundness", () => {
    const r1 = makeRun("r1", "2026-12-09T10:00:00.000Z");
    const r2 = makeRun("r2", "2026-12-09T12:00:00.000Z");
    const r3 = makeRun("r3", "2026-12-09T11:00:00.000Z");

    const q1 = makeQuestion("r1", "b", "2026-12-09T10:05:00.000Z");
    const q2 = makeQuestion("r2", "a", "2026-12-09T10:05:00.000Z");
    const q3 = makeQuestion("r1", "a", "2026-12-09T10:05:00.000Z");

    const base: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [r1],
      questions: [q1],
    };

    const delta1: typeof WorkflowRunsChange.Type = {
      _tag: "changed",
      runs: [r2, r3],
      removed: [],
      questions: [q2, q3],
      closed: [],
    };

    const after1 = applyWorkflowRunsUpdate(base, delta1);
    // Newest first by startedAt
    expect(after1.runs.map((r) => r.runId)).toEqual(["r2", "r3", "r1"]);
    // Unique runIds
    expect(new Set(after1.runs.map((r) => r.runId)).size).toBe(after1.runs.length);
    // Questions ordered by (askedAt, runId, name)
    expect(after1.questions.map(workflowQuestionKey)).toEqual([
      workflowQuestionKey(q3),
      workflowQuestionKey(q1),
      workflowQuestionKey(q2),
    ]);

    // Removals & closures
    const delta2: typeof WorkflowRunsChange.Type = {
      _tag: "changed",
      runs: [{ ...r3, status: "completed" }],
      removed: ["r1"],
      questions: [],
      closed: [{ runId: "r1", name: "b" }],
    };
    const after2 = applyWorkflowRunsUpdate(after1, delta2);
    expect(after2.runs.map((r) => r.runId)).toEqual(["r2", "r3"]);
    expect(after2.runs.find((r) => r.runId === "r3")?.status).toBe("completed");
    expect(after2.questions.map(workflowQuestionKey)).toEqual([
      workflowQuestionKey(q3),
      workflowQuestionKey(q2),
    ]);

    // Full snapshot replaces previous verbatim
    const replacement: WorkflowRunsSnapshot = { workflows: [], runs: [r1], questions: [] };
    expect(applyWorkflowRunsUpdate(after2, replacement)).toEqual(replacement);
  });
});
