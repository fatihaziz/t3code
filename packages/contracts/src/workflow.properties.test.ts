import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  decideThreadWorkflowState,
  deriveWorkflowAuthority,
  type WorkflowAuthorityContext,
} from "../../../apps/server/src/orchestration-v2/ThreadWorkflowDecider.ts";
import { IsoDateTime, RunId } from "./baseSchemas.ts";
import type { OrchestrationV2Run } from "./orchestrationV2.ts";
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
  type ThreadWorkflowCoreStage,
  type ThreadWorkflowFindingCategory,
  type ThreadWorkflowPhaseOperation,
  type ThreadWorkflowStage,
  type ThreadWorkflowWorker,
  type ThreadWorkflowWorkerStatus,
  type WorkflowQuestion,
  type WorkflowRun,
  WorkflowRunsChange,
  type WorkflowRunsSnapshot,
} from "./workflow.ts";

const decodeWorkflowState = Schema.decodeUnknownSync(ThreadWorkflowState);
const encodeWorkflowState = Schema.encodeSync(ThreadWorkflowState);
const decodeWorkflowSummary = Schema.decodeUnknownSync(ThreadWorkflowSummary);
const encodeWorkflowSummary = Schema.encodeSync(ThreadWorkflowSummary);
const decodeTokenSaverSummary = Schema.decodeUnknownSync(TokenSaverAccountingSummary);
const encodeTokenSaverSummary = Schema.encodeSync(TokenSaverAccountingSummary);

const FIXED_NOW = DateTime.makeUnsafe("2026-12-09T20:00:00.000Z");
const FIXED_ISO = IsoDateTime.make("2026-12-09T20:00:00.000Z");

const CORE_STAGES: readonly ThreadWorkflowCoreStage[] = ["FRAME", "EXPLORE", "BUILD", "PROVE"];
const ALL_STAGES: readonly ThreadWorkflowStage[] = [
  "FRAME",
  "EXPLORE",
  "BUILD",
  "PROVE",
  "BLOCKED",
  "DONE",
];
const WORKER_STATUSES: readonly ThreadWorkflowWorkerStatus[] = [
  "active",
  "completed",
  "blocked",
  "cancelled",
];
const FINDING_CATEGORIES: readonly ThreadWorkflowFindingCategory[] = [
  "failed_requirement",
  "regression",
  "design_invalidation",
  "cleanup",
  "suggestion",
  "style",
];
const NON_BLOCKING_CATEGORIES: readonly ThreadWorkflowFindingCategory[] = [
  "cleanup",
  "suggestion",
  "style",
];
const BLOCKING_CATEGORIES: readonly ThreadWorkflowFindingCategory[] = [
  "failed_requirement",
  "regression",
  "design_invalidation",
];
const RUN_STATUSES: readonly OrchestrationV2Run["status"][] = [
  "preparing",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
  "queued",
];
const ACTIVE_RUN_STATUS_SET = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(prob = 0.5): boolean {
    return this.next() < prob;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }

  subset<T>(items: readonly T[], prob = 0.5): T[] {
    return items.filter(() => this.bool(prob));
  }
}

function makeMainAuthority(runId: RunId): WorkflowAuthorityContext {
  return {
    currentMainRunId: runId,
    inactiveRunIds: new Set<RunId>(),
    hasRuns: true,
  };
}

function generateOperation(
  rng: SeededRng,
  state: ThreadWorkflowState | null,
  stepIndex: number,
): ThreadWorkflowPhaseOperation {
  if (state === null) {
    const checkCount = rng.int(1, 5);
    return {
      action: "frame",
      outcome: `Outcome ${stepIndex}`,
      scope: `Scope ${stepIndex}`,
      planOnly: rng.bool(0.25),
      auto: rng.bool(0.8),
      acceptanceChecks: Array.from({ length: checkCount }, (_, i) => ({
        id: `chk-${i + 1}`,
        description: `Check ${i + 1}`,
        required: i === 0 ? true : rng.bool(0.7),
        owner: rng.bool(0.5) ? `owner-${i + 1}` : null,
      })),
    };
  }

  const choice = rng.int(0, 9);
  switch (choice) {
    case 0: {
      const checkCount = rng.int(1, 5);
      return {
        action: "frame",
        outcome: `Outcome ${stepIndex}`,
        scope: `Scope ${stepIndex}`,
        planOnly: rng.bool(0.25),
        auto: rng.bool(0.8),
        acceptanceChecks: Array.from({ length: checkCount }, (_, i) => ({
          id: `chk-${i + 1}`,
          description: `Check ${i + 1}`,
          required: i === 0 ? true : rng.bool(0.7),
          owner: rng.bool(0.5) ? `owner-${i + 1}` : null,
        })),
      };
    }
    case 1:
      return {
        action: "explore",
        designDecision: `Design ${stepIndex}`,
        observations: [`Obs ${stepIndex}-a`, `Obs ${stepIndex}-b`],
      };
    case 2:
      return {
        action: "build",
        deliverable: `Deliverable ${stepIndex}`,
        workers: Array.from({ length: rng.int(0, 3) }, (_, i) => ({
          workerId: `worker-${i + 1}`,
          scope: `pkg-${i + 1}`,
          status: rng.pick(WORKER_STATUSES),
        })),
      };
    case 3: {
      const checks = state.acceptanceChecks;
      if (checks.length === 0) {
        return { action: "set_auto", auto: rng.bool() };
      }
      const chosen = rng.subset(checks, 0.7);
      const targets = chosen.length > 0 ? chosen : [rng.pick(checks)];
      return {
        action: "prove",
        evidence: targets.map((check) => ({
          checkId: check.id,
          status: rng.bool(0.8) ? ("passed" as const) : ("failed" as const),
          evidence: `Evidence ${stepIndex} for ${check.id}`,
        })),
      };
    }
    case 4: {
      const findingCount = rng.int(1, 3);
      const checkIds = state.acceptanceChecks.map((check) => check.id);
      return {
        action: "review",
        findings: Array.from({ length: findingCount }, (_, i) => {
          const category = rng.pick(FINDING_CATEGORIES);
          const affected =
            checkIds.length > 0 && isBlockingWorkflowFindingCategory(category)
              ? rng.subset(checkIds, 0.5)
              : [];
          return {
            id: `f-${stepIndex}-${i}`,
            summary: `Finding ${stepIndex}-${i}`,
            category,
            affectedCheckIds: affected,
          };
        }),
      };
    }
    case 5:
      return {
        action: "block",
        reason: `Blocked reason ${stepIndex}`,
        resumeCondition: `Resume condition ${stepIndex}`,
      };
    case 6:
      return {
        action: "resume",
        resolution: `Resolved ${stepIndex}`,
      };
    case 7:
      return { action: "complete" };
    case 8:
      return { action: "set_auto", auto: rng.bool() };
    default:
      return {
        action: "accept_plan",
        plan: {
          planId: `plan-${stepIndex}`,
          summary: `Plan ${stepIndex}`,
          coveredStages: rng.subset(CORE_STAGES, 0.5),
        },
      };
  }
}

describe("workflow contracts & state machine properties", () => {
  it("keeps repairRound non-negative, integer, and monotonic across 200 seeded transition traces", () => {
    const rng = new SeededRng(0x5eed0001);
    const mainRun = RunId.make("run:prop-main");
    const authority = makeMainAuthority(mainRun);

    for (let trial = 0; trial < 200; trial++) {
      let state: ThreadWorkflowState | null = null;

      for (let step = 0; step < 30; step++) {
        const operation = generateOperation(rng, state, step);
        const result = decideThreadWorkflowState({
          current: state,
          operation,
          authority,
          actorRunId: mainRun,
          actorRole: "main",
          now: FIXED_NOW,
        });

        if (Result.isFailure(result)) {
          continue;
        }

        const next = result.success;
        expect(Number.isInteger(next.repairRound)).toBe(true);
        expect(next.repairRound).toBeGreaterThanOrEqual(0);

        if (state === null) {
          expect(next.repairRound).toBe(0);
        } else {
          expect(next.repairRound).toBeGreaterThanOrEqual(state.repairRound);

          if (operation.action === "review") {
            const blockingFindings = operation.findings.filter((f) =>
              isBlockingWorkflowFindingCategory(f.category),
            );
            if (blockingFindings.length > 0) {
              expect(next.repairRound).toBe(state.repairRound + 1);
              const hasDesignInvalidation = blockingFindings.some(
                (f) => f.category === "design_invalidation",
              );
              const routesToExplore = hasDesignInvalidation || state.planOnly;
              expect(next.stage).toBe(routesToExplore ? "EXPLORE" : "BUILD");
              expect(next.satisfiedStages.includes("BUILD")).toBe(false);
              expect(next.satisfiedStages.includes("PROVE")).toBe(false);
              if (routesToExplore) {
                expect(next.satisfiedStages.includes("EXPLORE")).toBe(false);
              }
              const affectedSet = new Set(
                blockingFindings.flatMap((f) => f.affectedCheckIds ?? []),
              );
              for (const check of next.acceptanceChecks) {
                if (affectedSet.has(check.id)) {
                  expect(check.status).toBe("pending");
                  expect(check.evidence).toBeNull();
                  expect(check.verifiedAt).toBeNull();
                  expect(check.verifiedByRunId).toBeNull();
                  expect(check.verifiedRound).toBeNull();
                }
              }
            } else {
              // Non-blocking review findings never bump repairRound, rewind stage, or wipe checks.
              expect(next.repairRound).toBe(state.repairRound);
              expect(next.stage).toBe(state.stage);
              expect(next.satisfiedStages).toEqual(state.satisfiedStages);
              expect(next.acceptanceChecks).toEqual(state.acceptanceChecks);
            }
          } else {
            expect(next.repairRound).toBe(state.repairRound);
          }
        }

        state = next;
      }
    }
  });

  it("enforces DONE gate soundness across 200 seeded check matrices (required vs optional, planOnly)", () => {
    const rng = new SeededRng(0x5eed0002);
    const mainRun = RunId.make("run:done-gate");
    const authority = makeMainAuthority(mainRun);

    for (let trial = 0; trial < 200; trial++) {
      const planOnly = rng.bool(0.35);
      const checkCount = rng.int(0, 10);
      const checks: ThreadWorkflowAcceptanceCheck[] = Array.from({ length: checkCount }, (_, i) => {
        const status = rng.pick(["pending", "passed", "failed"] as const);
        const evidenceKind = rng.int(0, 3);
        const evidence =
          evidenceKind === 0 ? null : evidenceKind === 1 ? "   " : `Verified output #${trial}-${i}`;
        return {
          id: `check-${i}`,
          description: `Check ${i}`,
          required: rng.bool(0.6),
          status,
          owner: rng.bool(0.5) ? `owner-${i}` : null,
          evidence,
          verifiedAt: status === "passed" ? FIXED_ISO : null,
          verifiedByRunId: status === "passed" ? mainRun : null,
          verifiedRound: status === "passed" ? 0 : null,
        };
      });

      const satisfiedStages = rng.subset(CORE_STAGES, 0.75);
      const stage = rng.pick(ALL_STAGES);
      const state: ThreadWorkflowState = {
        stage,
        interruptedStage: stage === "BLOCKED" ? rng.pick(CORE_STAGES) : null,
        auto: rng.bool(),
        repairRound: rng.int(0, 5),
        ownerRunId: mainRun,
        planOnly,
        outcome: "Complete gate test",
        scope: "contracts",
        acceptanceChecks: checks,
        designDecision: "Deterministic gate",
        observations: ["obs-1"],
        deliverable: planOnly ? null : "artifact",
        workers: [],
        acceptedPlans: [],
        satisfiedStages,
        findings: [],
        blocker:
          stage === "BLOCKED"
            ? { reason: "waiting", resumeCondition: "unblock", blockedAt: FIXED_ISO }
            : null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      };

      const result = decideThreadWorkflowState({
        current: state,
        operation: { action: "complete" },
        authority,
        actorRunId: mainRun,
        actorRole: "main",
        now: FIXED_NOW,
      });

      const hasRequiredStages =
        satisfiedStages.includes("FRAME") &&
        satisfiedStages.includes("EXPLORE") &&
        satisfiedStages.includes("PROVE") &&
        (planOnly || satisfiedStages.includes("BUILD"));
      const allRequiredChecksPassedWithEvidence =
        checks.length > 0 &&
        checks.every(
          (c) =>
            !c.required ||
            (c.status === "passed" && c.evidence !== null && c.evidence.trim().length > 0),
        );
      const expectedAllowed =
        stage !== "BLOCKED" && hasRequiredStages && allRequiredChecksPassedWithEvidence;

      expect(Result.isSuccess(result)).toBe(expectedAllowed);
      if (Result.isSuccess(result)) {
        expect(result.success.stage).toBe("DONE");
        expect(result.success.blocker).toBeNull();
        expect(result.success.interruptedStage).toBeNull();
      }
    }
  });

  it("enforces ownerRunId authority against stale, superseded, inactive, and child runs across 250 rosters", () => {
    const rng = new SeededRng(0x5eed0003);

    for (let trial = 0; trial < 250; trial++) {
      const runCount = rng.int(0, 8);
      const runs: Array<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">> = Array.from(
        { length: runCount },
        (_, i) => ({
          id: RunId.make(`run:t${trial}-r${i}`),
          ordinal: i + 1,
          status: rng.pick(RUN_STATUSES),
        }),
      );

      const authority = deriveWorkflowAuthority(runs);

      // Verify highest-ordinal active run is authoritative and all others are inactive.
      const activeRuns = runs.filter((r) => ACTIVE_RUN_STATUS_SET.has(r.status));
      const expectedMain = activeRuns.length > 0 ? activeRuns[activeRuns.length - 1]!.id : null;
      expect(authority.currentMainRunId).toBe(expectedMain);
      expect(authority.hasRuns).toBe(runs.length > 0);
      for (const run of runs) {
        if (run.id === expectedMain) {
          expect(authority.inactiveRunIds.has(run.id)).toBe(false);
        } else {
          expect(authority.inactiveRunIds.has(run.id)).toBe(true);
        }
      }

      const operations: readonly ThreadWorkflowPhaseOperation[] = [
        {
          action: "frame",
          outcome: "Auth test",
          scope: "contracts",
          acceptanceChecks: [{ id: "c1", description: "check 1" }],
        },
        { action: "set_auto", auto: false },
      ];

      for (const op of operations) {
        // Child actors are ALWAYS rejected regardless of run ID.
        const childResult = decideThreadWorkflowState({
          current: null,
          operation: op,
          authority,
          actorRunId: expectedMain ?? RunId.make("run:child-attempt"),
          actorRole: "child",
          now: FIXED_NOW,
        });
        expect(Result.isFailure(childResult)).toBe(true);

        // Every inactive or superseded run is rejected.
        for (const inactiveId of authority.inactiveRunIds) {
          const staleResult = decideThreadWorkflowState({
            current: null,
            operation: op,
            authority,
            actorRunId: inactiveId,
            actorRole: "main",
            now: FIXED_NOW,
          });
          expect(Result.isFailure(staleResult)).toBe(true);
        }

        // Unknown foreign run ID is rejected whenever runs exist.
        if (runs.length > 0) {
          const foreignResult = decideThreadWorkflowState({
            current: null,
            operation: op,
            authority,
            actorRunId: RunId.make(`run:foreign-${trial}`),
            actorRole: "main",
            now: FIXED_NOW,
          });
          expect(Result.isFailure(foreignResult)).toBe(true);
        }

        // Current main run succeeds.
        if (expectedMain !== null) {
          const mainResult = decideThreadWorkflowState({
            current: null,
            operation: op,
            authority,
            actorRunId: expectedMain,
            actorRole: "main",
            now: FIXED_NOW,
          });
          expect(Result.isSuccess(mainResult)).toBe(true);
          if (Result.isSuccess(mainResult)) {
            expect(mainResult.success.ownerRunId).toBe(expectedMain);
          }
        }
      }
    }
  });

  it("preserves interruptedStage and state across BLOCKED -> re-block -> resume across 150 seeded states", () => {
    const rng = new SeededRng(0x5eed0004);
    const mainRun = RunId.make("run:blocked-prop");
    const authority = makeMainAuthority(mainRun);

    for (let trial = 0; trial < 150; trial++) {
      const originStage = rng.pick(CORE_STAGES);
      const repairRound = rng.int(0, 6);
      const satisfiedStages = rng.subset(CORE_STAGES, 0.6);
      const baseState: ThreadWorkflowState = {
        stage: originStage,
        interruptedStage: null,
        auto: rng.bool(),
        repairRound,
        ownerRunId: mainRun,
        planOnly: rng.bool(0.3),
        outcome: `Outcome ${trial}`,
        scope: `Scope ${trial}`,
        acceptanceChecks: [
          {
            id: "c1",
            description: "Primary check",
            required: true,
            status: rng.pick(["pending", "passed", "failed"] as const),
            owner: "owner-1",
            evidence: rng.bool() ? "ev-1" : null,
            verifiedAt: null,
            verifiedByRunId: null,
            verifiedRound: null,
          },
        ],
        designDecision: "Decision",
        observations: ["obs-1"],
        deliverable: "deliverable",
        workers: [
          {
            workerId: "w-1",
            scope: "contracts",
            status: rng.pick(WORKER_STATUSES),
            updatedAt: FIXED_ISO,
          },
        ],
        acceptedPlans: [],
        satisfiedStages,
        findings: [],
        blocker: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      };

      const blocked = decideThreadWorkflowState({
        current: baseState,
        operation: {
          action: "block",
          reason: `Reason ${trial}`,
          resumeCondition: `Condition ${trial}`,
        },
        authority,
        actorRunId: mainRun,
        actorRole: "main",
        now: FIXED_NOW,
      });
      expect(Result.isSuccess(blocked)).toBe(true);
      if (Result.isFailure(blocked)) continue;

      expect(blocked.success.stage).toBe("BLOCKED");
      expect(blocked.success.interruptedStage).toBe(originStage);
      expect(blocked.success.repairRound).toBe(repairRound);
      expect(blocked.success.acceptanceChecks).toEqual(baseState.acceptanceChecks);
      expect(blocked.success.satisfiedStages).toEqual(baseState.satisfiedStages);

      // Re-blocking while already BLOCKED must preserve original interruptedStage.
      const reblocked = decideThreadWorkflowState({
        current: blocked.success,
        operation: {
          action: "block",
          reason: `Updated reason ${trial}`,
          resumeCondition: `Updated condition ${trial}`,
        },
        authority,
        actorRunId: mainRun,
        actorRole: "main",
        now: FIXED_NOW,
      });
      expect(Result.isSuccess(reblocked)).toBe(true);
      if (Result.isFailure(reblocked)) continue;
      expect(reblocked.success.stage).toBe("BLOCKED");
      expect(reblocked.success.interruptedStage).toBe(originStage);

      // Advancing actions (including re-framing) are rejected while BLOCKED.
      const blockedActions: readonly ThreadWorkflowPhaseOperation[] = [
        {
          action: "frame",
          outcome: "reframe",
          scope: "contracts",
          acceptanceChecks: [{ id: "c1", description: "Primary check" }],
        },
        { action: "explore", designDecision: "d", observations: ["o"] },
        { action: "build", deliverable: "x" },
        {
          action: "prove",
          evidence: [{ checkId: "c1", status: "passed", evidence: "e" }],
        },
        {
          action: "review",
          findings: [
            {
              id: "f1",
              summary: "s",
              category: rng.pick(NON_BLOCKING_CATEGORIES),
            },
          ],
        },
        { action: "complete" },
      ];
      for (const action of blockedActions) {
        const res = decideThreadWorkflowState({
          current: reblocked.success,
          operation: action,
          authority,
          actorRunId: mainRun,
          actorRole: "main",
          now: FIXED_NOW,
        });
        expect(Result.isFailure(res)).toBe(true);
      }

      // Resuming restores exact interruptedStage and clears blocker without losing work.
      const resumed = decideThreadWorkflowState({
        current: reblocked.success,
        operation: { action: "resume", resolution: "Unblocked" },
        authority,
        actorRunId: mainRun,
        actorRole: "main",
        now: FIXED_NOW,
      });
      expect(Result.isSuccess(resumed)).toBe(true);
      if (Result.isFailure(resumed)) continue;
      expect(resumed.success.stage).toBe(originStage);
      expect(resumed.success.interruptedStage).toBeNull();
      expect(resumed.success.blocker).toBeNull();
      expect(resumed.success.repairRound).toBe(repairRound);
      expect(resumed.success.acceptanceChecks).toEqual(baseState.acceptanceChecks);
      expect(resumed.success.workers).toEqual(baseState.workers);
      expect(resumed.success.satisfiedStages).toEqual(baseState.satisfiedStages);
    }

    // DONE cannot be blocked.
    const doneState: ThreadWorkflowState = {
      stage: "DONE",
      interruptedStage: null,
      auto: true,
      repairRound: 0,
      ownerRunId: mainRun,
      planOnly: false,
      outcome: "Done",
      scope: "contracts",
      acceptanceChecks: [],
      designDecision: null,
      observations: [],
      deliverable: "done",
      workers: [],
      acceptedPlans: [],
      satisfiedStages: ["FRAME", "EXPLORE", "BUILD", "PROVE"],
      findings: [],
      blocker: null,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
    };
    const blockDone = decideThreadWorkflowState({
      current: doneState,
      operation: { action: "block", reason: "late", resumeCondition: "never" },
      authority,
      actorRunId: mainRun,
      actorRole: "main",
      now: FIXED_NOW,
    });
    expect(Result.isFailure(blockDone)).toBe(true);
  });

  it("maintains threadWorkflowSummary arithmetic, openCheck selection, and schema round-trip across 200 seeded states", () => {
    expect(threadWorkflowSummary(null)).toBeUndefined();
    expect(threadWorkflowSummary(undefined)).toBeUndefined();

    const rng = new SeededRng(0x5eed0005);

    for (let trial = 0; trial < 200; trial++) {
      const stage = rng.pick(ALL_STAGES);
      const checks: ThreadWorkflowAcceptanceCheck[] = Array.from(
        { length: rng.int(0, 12) },
        (_, i) => {
          const status = rng.pick(["pending", "passed", "failed"] as const);
          return {
            id: `c-${trial}-${i}`,
            description: `Description ${i}`,
            required: rng.bool(0.75),
            status,
            owner: rng.bool(0.5) ? `owner-${i}` : null,
            evidence: rng.bool(0.5) ? `evidence-${i}` : null,
            verifiedAt: status === "passed" ? FIXED_ISO : null,
            verifiedByRunId: status === "passed" ? RunId.make(`run:${trial}`) : null,
            verifiedRound: status === "passed" ? rng.int(0, 4) : null,
          };
        },
      );
      const workers: ThreadWorkflowWorker[] = Array.from({ length: rng.int(0, 10) }, (_, i) => ({
        workerId: `w-${i}`,
        scope: `scope-${i}`,
        status: rng.pick(WORKER_STATUSES),
        updatedAt: FIXED_ISO,
      }));
      const outcome = rng.bool(0.8) ? `Outcome ${trial}` : null;
      const deliverable = rng.bool(0.5) ? `Deliverable ${trial}` : null;
      const repairRound = rng.int(0, 20);

      const state: ThreadWorkflowState = {
        stage,
        interruptedStage: stage === "BLOCKED" ? rng.pick(CORE_STAGES) : null,
        auto: rng.bool(),
        repairRound,
        ownerRunId: rng.bool(0.8) ? RunId.make(`run:${trial}`) : null,
        planOnly: rng.bool(0.3),
        outcome,
        scope: rng.bool(0.8) ? `Scope ${trial}` : null,
        acceptanceChecks: checks,
        designDecision: rng.bool(0.5) ? `Design ${trial}` : null,
        observations: rng.bool(0.5) ? [`obs-${trial}`] : [],
        deliverable,
        workers,
        acceptedPlans: [],
        satisfiedStages: rng.subset(CORE_STAGES, 0.5),
        findings: Array.from({ length: rng.int(0, 3) }, (_, i) => {
          const category = rng.pick(FINDING_CATEGORIES);
          return {
            id: `finding-${i}`,
            summary: `Summary ${i}`,
            category,
            blocking: isBlockingWorkflowFindingCategory(category),
            affectedCheckIds: [],
            recordedAt: FIXED_ISO,
            repairRound: rng.int(0, repairRound),
          };
        }),
        blocker:
          stage === "BLOCKED"
            ? { reason: "Blocked", resumeCondition: "Resume", blockedAt: FIXED_ISO }
            : null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
      };

      // Schema round-trip on ThreadWorkflowState.
      const decodedState = decodeWorkflowState(encodeWorkflowState(state));
      expect(decodedState).toEqual(state);

      const summary = threadWorkflowSummary(state);
      expect(summary).toBeDefined();
      if (!summary) continue;

      // Check count conservation and first open check pointer.
      expect(summary.totalCheckCount).toBe(checks.length);
      expect(summary.passedCheckCount + summary.openCheckCount).toBe(summary.totalCheckCount);
      const expectedFirstOpen = checks.find((c) => c.status !== "passed") ?? null;
      expect(summary.openCheck).toEqual(expectedFirstOpen);
      expect(summary.openCheck === null).toBe(summary.openCheckCount === 0);

      // Worker count conservation.
      const cancelledCount = workers.filter((w) => w.status === "cancelled").length;
      expect(summary.workerCounts.total).toBe(workers.length);
      expect(
        summary.workerCounts.active +
          summary.workerCounts.completed +
          summary.workerCounts.blocked +
          cancelledCount,
      ).toBe(summary.workerCounts.total);

      // Task priority: deliverable overrides outcome.
      expect(summary.currentTask).toBe(deliverable ?? outcome);
      expect(summary.repairRound).toBe(repairRound);
      expect(summary.stage).toBe(stage);

      // Schema round-trip on ThreadWorkflowSummary.
      const decodedSummary = decodeWorkflowSummary(encodeWorkflowSummary(summary));
      expect(decodedSummary).toEqual(summary);
    }
  });

  it("keeps applyWorkflowRunsUpdate sorted, deduplicated, and free of removed/closed entries across 100 delta chains", () => {
    const rng = new SeededRng(0x5eed0006);

    const makeRun = (id: string, minute: number): WorkflowRun => ({
      runId: id,
      workflow: "wf-main",
      version: 1,
      title: `Run ${id}`,
      status: "running",
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: `2026-12-09T10:${String(minute).padStart(2, "0")}:00.000Z`,
      updatedAt: `2026-12-09T10:${String(minute).padStart(2, "0")}:30.000Z`,
      endedAt: null,
    });

    const makeQuestion = (runId: string, name: string, minute: number): WorkflowQuestion => ({
      runId,
      name,
      request: { title: `Q ${name}` },
      askedAt: `2026-12-09T10:${String(minute).padStart(2, "0")}:00.000Z`,
      thread: null,
    });

    for (let trial = 0; trial < 100; trial++) {
      let snapshot: WorkflowRunsSnapshot = {
        workflows: [],
        runs: Array.from({ length: rng.int(0, 6) }, (_, i) => makeRun(`r-${i}`, rng.int(0, 59))),
        questions: Array.from({ length: rng.int(0, 4) }, (_, i) =>
          makeQuestion(`r-${i}`, `q-${i}`, rng.int(0, 59)),
        ),
      };

      for (let step = 0; step < 5; step++) {
        const existingRunIds = snapshot.runs.map((r) => r.runId);
        const removed = rng.subset(existingRunIds, 0.3);
        const removedSet = new Set(removed);
        const updatedRuns = Array.from({ length: rng.int(0, 4) }, () =>
          makeRun(`r-${rng.int(0, 8)}`, rng.int(0, 59)),
        ).filter((run) => !removedSet.has(run.runId));
        const closed = rng
          .subset(snapshot.questions, 0.3)
          .map((q) => ({ runId: q.runId, name: q.name }));
        const closedSet = new Set(closed.map(workflowQuestionKey));
        const updatedQuestions = Array.from({ length: rng.int(0, 3) }, () =>
          makeQuestion(`r-${rng.int(0, 8)}`, `q-${rng.int(0, 4)}`, rng.int(0, 59)),
        ).filter((question) => !closedSet.has(workflowQuestionKey(question)));

        const change: typeof WorkflowRunsChange.Type = {
          _tag: "changed",
          runs: updatedRuns,
          removed,
          questions: updatedQuestions,
          closed,
        };

        snapshot = applyWorkflowRunsUpdate(snapshot, change);

        // No duplicate runIds and no removed runIds remain.
        const runIds = snapshot.runs.map((r) => r.runId);
        expect(new Set(runIds).size).toBe(runIds.length);
        for (const id of removed) {
          expect(runIds.includes(id)).toBe(false);
        }

        // Runs sorted newest-first (non-increasing startedAt).
        for (let i = 1; i < snapshot.runs.length; i++) {
          expect(snapshot.runs[i - 1]!.startedAt >= snapshot.runs[i]!.startedAt).toBe(true);
        }

        // No duplicate question keys and no closed keys remain.
        const qKeys = snapshot.questions.map(workflowQuestionKey);
        expect(new Set(qKeys).size).toBe(qKeys.length);
        for (const c of closed) {
          expect(qKeys.includes(workflowQuestionKey(c))).toBe(false);
        }

        // Questions sorted ascending by (askedAt, runId, name).
        for (let i = 1; i < snapshot.questions.length; i++) {
          const prev = snapshot.questions[i - 1]!;
          const curr = snapshot.questions[i]!;
          const ordered =
            prev.askedAt < curr.askedAt ||
            (prev.askedAt === curr.askedAt && prev.runId < curr.runId) ||
            (prev.askedAt === curr.askedAt && prev.runId === curr.runId && prev.name <= curr.name);
          expect(ordered).toBe(true);
        }
      }
    }
  });

  it("keeps blocking finding classification exact and TokenSaver zero vs unavailable contracts distinct", () => {
    for (const category of BLOCKING_CATEGORIES) {
      expect(isBlockingWorkflowFindingCategory(category)).toBe(true);
    }
    for (const category of NON_BLOCKING_CATEGORIES) {
      expect(isBlockingWorkflowFindingCategory(category)).toBe(false);
    }

    const rng = new SeededRng(0x5eed0007);
    const zero = zeroTokenSaverAccounting();
    expect(zero.status).toBe("available");
    expect(zero.netSavedTokens).toBe(0);
    expect(zero.unavailableReason).toBeNull();
    expect(zero.complete).toBe(true);
    expect(decodeTokenSaverSummary(encodeTokenSaverSummary(zero))).toEqual(zero);

    for (let trial = 0; trial < 50; trial++) {
      const reason = `helper-unavailable-${trial}-${rng.int(1, 999)}`;
      const unavail = unavailableTokenSaverAccounting(reason);
      expect(unavail.status).toBe("unavailable");
      expect(unavail.netSavedTokens).toBeNull();
      expect(unavail.unavailableReason).toBe(reason);
      expect(unavail.complete).toBe(false);
      expect(decodeTokenSaverSummary(encodeTokenSaverSummary(unavail))).toEqual(unavail);
    }
  });
});
