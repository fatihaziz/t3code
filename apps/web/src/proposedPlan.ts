import { displayedPlanMarkdown, proposedPlanTitle } from "@t3tools/shared/proposedPlanText";
import { msg } from "gt-react";
import type {
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  PlanId,
  ProviderInteractionMode,
  RunId,
} from "@t3tools/contracts";

import { m, type MessageResolver } from "./i18n/messages";
import type { TimelineEntry } from "./session-logic";
import { delegationPrompt } from "./components/chat/composerTaskCommand";

export function buildCollapsedProposedPlanPreviewMarkdown(
  planMarkdown: string,
  options?: {
    maxLines?: number;
  },
  resolve: MessageResolver = m,
): string {
  const maxLines = options?.maxLines ?? 8;
  const { markdown, separatorLine } = displayedPlanMarkdown(planMarkdown);
  const lines = markdown.split(/\r?\n/);
  const previewLines: string[] = [];
  let visibleLineCount = 0;
  let hasMoreContent = false;
  let openFence: { marker: string; indent: string } | null = null;

  for (const [index, line] of lines.entries()) {
    const isVisibleLine = index !== separatorLine && line.trim().length > 0;
    if (isVisibleLine && visibleLineCount >= maxLines) {
      hasMoreContent = true;
      break;
    }
    previewLines.push(line);
    if (isVisibleLine) {
      visibleLineCount += 1;
    }
    const match = /^( {0,3})(?:(`{3,})[^`]*|(~{3,}).*)$/s.exec(line);
    const fence = match?.[2] ?? match?.[3];
    if (match === null || fence === undefined) {
      continue;
    }
    if (openFence === null) {
      openFence = { marker: fence, indent: match[1] ?? "" };
    } else if (
      fence[0] === openFence.marker[0] &&
      fence.length >= openFence.marker.length &&
      line.trim() === fence
    ) {
      openFence = null;
    }
  }

  while (previewLines.length > 0 && previewLines.at(-1)?.trim().length === 0) {
    previewLines.pop();
  }

  if (previewLines.length === 0) {
    return proposedPlanTitle(planMarkdown) ?? resolve(msg("Plan preview unavailable."));
  }

  if (openFence !== null) {
    previewLines.push(openFence.indent + openFence.marker);
  }

  if (hasMoreContent) {
    previewLines.push("", "...");
  }

  return previewLines.join("\n");
}

function sanitizePlanFileSegment(input: string): string {
  const sanitized = input
    .toLowerCase()
    .replace(/[`'".,!?()[\]{}]+/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "plan";
}

const planPrefix = "PLEASE IMPLEMENT THIS PLAN:\n";
const workerPrefix =
  "Implement this plan directly in this thread without delegating this turn.\n\n" + planPrefix;
const orchestratorPrefix = delegationPrompt("orchestrate", planPrefix);

export type PlanReplyAction = "orchestrator" | "worker" | "rethink";

export function planImplementationPrompt(
  role: Exclude<PlanReplyAction, "rethink">,
  markdown: string,
  commands: ReadonlyArray<{ readonly name: string }>,
): string {
  if (role === "worker") return workerPrefix + markdown;
  const swarm = commands.find((command) => command.name.toLowerCase() === "swarm");
  return (swarm ? `/${swarm.name} ${planPrefix}` : orchestratorPrefix) + markdown;
}

export function isPlanImplementationPrompt(text: string): boolean {
  return (
    text.startsWith(workerPrefix) ||
    text.startsWith(orchestratorPrefix) ||
    text.replace(/^\/swarm /i, "").startsWith(planPrefix)
  );
}

export interface PlanReply {
  readonly rowId: string;
  readonly markdown: string;
  readonly planId?: PlanId;
}

const RECOVERABLE_TRAILING_RUN_STATUSES = new Set([
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

/**
 * Resolves the completed run whose plan can still be accepted or rethought.
 * Trailing interrupted/failed/cancelled/rolled-back runs do not hide an earlier
 * completed plan, and an active formal proposed plan stays actionable even if
 * interactionMode switched out of Plan.
 */
export function resolveActionablePlanRun(input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly plans: ReadonlyArray<{
    readonly kind: string;
    readonly status: string;
    readonly runId: RunId | null;
  }>;
  readonly interactionMode: ProviderInteractionMode | null | undefined;
}): OrchestrationV2Run | undefined {
  let latestCompleted: OrchestrationV2Run | undefined;
  for (let index = input.runs.length - 1; index >= 0; index--) {
    const run = input.runs[index]!;
    if (run.delegatedCompletion) continue;
    if (run.status === "completed") {
      latestCompleted = run;
      break;
    }
    if (RECOVERABLE_TRAILING_RUN_STATUSES.has(run.status)) {
      continue;
    }
    return undefined;
  }
  if (!latestCompleted) return undefined;
  if (input.interactionMode === "plan") {
    return latestCompleted;
  }
  return input.plans.some(
    (plan) =>
      plan.kind === "proposed_plan" &&
      plan.status === "active" &&
      plan.runId === latestCompleted.id,
  )
    ? latestCompleted
    : undefined;
}

export function findPlanReply(
  entries: ReadonlyArray<TimelineEntry>,
  runId: RunId,
  attempt: OrchestrationV2RunAttempt | undefined,
): PlanReply | null {
  const proposal = entries.findLast(
    (entry) =>
      entry.kind === "proposed-plan" &&
      entry.proposedPlan.runId === runId &&
      entry.projectedItem?.visibility === "local" &&
      (!attempt || entry.attempt?.id === attempt.id),
  );
  if (proposal?.kind === "proposed-plan") {
    const plan = proposal.proposedPlan;
    const item = proposal.projectedItem?.item;
    return item?.type === "proposed_plan" &&
      item.status === "completed" &&
      !item.streaming &&
      plan.status === "active" &&
      plan.planMarkdown.trim()
      ? { rowId: proposal.id, markdown: plan.planMarkdown, planId: plan.id }
      : null;
  }
  if (attempt?.startedModes?.interactionMode !== "plan" || attempt.status !== "completed")
    return null;
  let fallback: PlanReply | null = null;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (
      entry.kind !== "message" ||
      entry.attempt?.id !== attempt.id ||
      entry.projectedItem?.visibility !== "local"
    )
      continue;
    const item = entry.projectedItem.item;
    if (
      item.type === "assistant_message" &&
      item.runId === runId &&
      item.status === "completed" &&
      !item.streaming &&
      item.delivery !== "async" &&
      (item.providerThreadId === null || item.providerThreadId === attempt.providerThreadId) &&
      entry.message.text.trim().length > 0
    ) {
      if (item.phase === "final_answer") return { rowId: entry.id, markdown: entry.message.text };
      if (item.phase === undefined) fallback ??= { rowId: entry.id, markdown: entry.message.text };
    }
  }
  return fallback;
}

export function buildProposedPlanMarkdownFilename(planMarkdown: string): string {
  const title = proposedPlanTitle(planMarkdown);
  return `${sanitizePlanFileSegment(title ?? "plan")}.md`;
}

export function normalizePlanMarkdownForExport(planMarkdown: string): string {
  return `${planMarkdown.trimEnd()}\n`;
}

export function downloadPlanAsTextFile(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
