import { PlanId, RunId, type OrchestrationV2Run } from "@t3tools/contracts";
import { stripDisplayedPlanMarkdown } from "@t3tools/shared/proposedPlanText";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCollapsedProposedPlanPreviewMarkdown,
  resolveActionablePlanRun,
} from "./proposedPlan";

describe("buildCollapsedProposedPlanPreviewMarkdown", () => {
  it.each(["node smoke-check.mjs"])(
    "keeps an exact-fit preview with %s in the code example",
    (example) => {
      const body = Array.from({ length: 7 }, (_, index) => `Step ${index + 1}`).join("\n");
      const plan = ["```sh", example, "```", "", "# Release plan", "", body].join("\n");
      const displayed = stripDisplayedPlanMarkdown(plan);
      expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 10 })).toBe(displayed);
      expect(
        buildCollapsedProposedPlanPreviewMarkdown(`${plan}\nAnother step`, { maxLines: 10 }),
      ).toBe(`${displayed}\n\n...`);
    },
  );

  it("closes a code block the preview cuts through, so the ellipsis stays outside it", () => {
    const plan = [
      "- Step",
      "  ```ts",
      "  const a = 1;",
      "  const b = 2;",
      "  ```",
      "",
      "Done.",
    ].join("\n");
    expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 3 })).toBe(
      ["- Step", "  ```ts", "  const a = 1;", "  ```", "", "..."].join("\n"),
    );
  });
});

function fakeRun(
  id: string,
  status: OrchestrationV2Run["status"],
  delegatedCompletion = false,
): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    status,
    delegatedCompletion,
  } as unknown as OrchestrationV2Run;
}

function fakeProposedPlan(id: string, runId: string, status: string) {
  return {
    id: PlanId.make(id),
    runId: RunId.make(runId),
    kind: "proposed_plan",
    status,
  };
}

describe("resolveActionablePlanRun", () => {
  it("walks past trailing interrupted/failed/cancelled/rolled_back runs to the completed plan run", () => {
    const planRun = fakeRun("run-1", "completed");
    const interrupted = fakeRun("run-2", "interrupted");
    const failed = fakeRun("run-3", "failed");
    const plan = fakeProposedPlan("plan-1", "run-1", "active");

    expect(
      resolveActionablePlanRun({
        runs: [planRun, interrupted, failed],
        plans: [plan],
        interactionMode: "plan",
      }),
    ).toBe(planRun);
  });

  it("keeps an active formal proposed plan actionable even if interactionMode left plan", () => {
    const planRun = fakeRun("run-1", "completed");
    const interruptedAccept = fakeRun("run-2", "interrupted");
    const reactivatedPlan = fakeProposedPlan("plan-1", "run-1", "active");

    expect(
      resolveActionablePlanRun({
        runs: [planRun, interruptedAccept],
        plans: [reactivatedPlan],
        interactionMode: "default",
      }),
    ).toBe(planRun);
  });

  it("hides actions when a newer run is live or when a newer completed run superseded the plan", () => {
    const planRun = fakeRun("run-1", "completed");
    const liveRun = fakeRun("run-2", "running");
    const completedImpl = fakeRun("run-3", "completed");
    const activePlan = fakeProposedPlan("plan-1", "run-1", "active");
    const completedPlan = fakeProposedPlan("plan-1", "run-1", "completed");

    expect(
      resolveActionablePlanRun({
        runs: [planRun, liveRun],
        plans: [activePlan],
        interactionMode: "plan",
      }),
    ).toBeUndefined();

    expect(
      resolveActionablePlanRun({
        runs: [planRun, completedImpl],
        plans: [completedPlan],
        interactionMode: "default",
      }),
    ).toBeUndefined();
  });

  it("preserves hiding plain-Markdown plans when interactionMode is default", () => {
    const plainPlanRun = fakeRun("run-1", "completed");
    expect(
      resolveActionablePlanRun({
        runs: [plainPlanRun],
        plans: [],
        interactionMode: "default",
      }),
    ).toBeUndefined();
  });
});
