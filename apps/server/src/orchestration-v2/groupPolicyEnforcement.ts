import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings, ThreadGroupEffortCeiling } from "@t3tools/contracts/settings";
import {
  evaluateModelAgainstGroupPolicy,
  isGroupPauseActive,
  isThreadSettledForBulkOrAuto,
  resolveEffectiveGroupPolicy,
  type EffectiveGroupPolicy,
  type ModelPolicyEvaluation,
  type SettledGuardThread,
} from "@t3tools/shared/groupPolicy";

const EFFORT_OPTION_IDS = new Set(["reasoningEffort", "effort", "thinkingLevel"]);

function normalizeEffortValue(value: unknown): ThreadGroupEffortCeiling | null {
  if (typeof value !== "string") return null;
  switch (value.toLowerCase()) {
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "max":
    case "xhigh":
    case "extra_high":
    case "ultracode":
      return "max";
    default:
      return null;
  }
}

export function extractEffortFromModelSelection(
  selection: Pick<ModelSelection, "options">,
): ThreadGroupEffortCeiling | null {
  const options = selection.options;
  if (!options) return null;
  for (const option of options) {
    if (EFFORT_OPTION_IDS.has(option.id)) {
      return normalizeEffortValue(option.value);
    }
  }
  return null;
}

const EFFORT_RANK: Readonly<Record<ThreadGroupEffortCeiling, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  max: 3,
};

function clampSelectionEffort(
  selection: ModelSelection,
  ceiling: ThreadGroupEffortCeiling,
): ModelSelection {
  if (!selection.options) return selection;
  const ceilingRank = EFFORT_RANK[ceiling];
  const options = selection.options.map((option) => {
    if (!EFFORT_OPTION_IDS.has(option.id)) return option;
    const effort = normalizeEffortValue(option.value);
    if (effort === null || EFFORT_RANK[effort] <= ceilingRank) return option;
    return { ...option, value: ceiling };
  });
  return { ...selection, options };
}

export interface GroupPolicyCheckResult {
  readonly policy: EffectiveGroupPolicy | null;
  readonly evaluation: ModelPolicyEvaluation | null;
  readonly modelSelection: ModelSelection;
  readonly blockedMessage: string | null;
  readonly warningMessage: string | null;
  readonly throttled: boolean;
}

/**
 * Shared fail-closed group policy check for Orchestrator, MCP subagent
 * delegation, and `t3_thread_configure`.
 * Never mutates settled/archived/deleted threads.
 */
export function evaluateGroupPolicyForModelSelection(input: {
  readonly settings: Pick<ServerSettings, "threadGroupsEnabled" | "threadGroupPolicies">;
  readonly group: ThreadGroup | null | undefined;
  readonly modelSelection: ModelSelection;
  readonly thread?: SettledGuardThread;
  readonly nowMs?: number;
}): GroupPolicyCheckResult {
  const passThrough: GroupPolicyCheckResult = {
    policy: null,
    evaluation: null,
    modelSelection: input.modelSelection,
    blockedMessage: null,
    warningMessage: null,
    throttled: false,
  };
  if (!input.settings.threadGroupsEnabled || !input.group) return passThrough;
  if (input.thread && isThreadSettledForBulkOrAuto(input.thread)) return passThrough;
  const policies = input.settings.threadGroupPolicies;
  if (Object.keys(policies).length === 0) return passThrough;

  // oxlint-disable-next-line effecttsgo/global-date -- pure sync policy check accepts nowMs and falls back to wall clock
  const nowMs = input.nowMs ?? Date.now();
  const policy = resolveEffectiveGroupPolicy(input.group, policies, nowMs);
  if (policy.appliedChainGroupIds.length === 0) return passThrough;

  const effort = extractEffortFromModelSelection(input.modelSelection);
  const evaluation = evaluateModelAgainstGroupPolicy(
    policy,
    input.modelSelection.instanceId,
    input.modelSelection.model,
    effort,
    nowMs,
  );
  const pauseActive = isGroupPauseActive(policy, nowMs);
  const throttled = pauseActive && policy.pausedMode === "throttle";
  const modelSelection =
    evaluation.effortClamped !== undefined
      ? clampSelectionEffort(input.modelSelection, evaluation.effortClamped)
      : input.modelSelection;

  if (evaluation.decision === "block") {
    const blockedMessage =
      pauseActive && policy.pausedMode === "block"
        ? policy.pausedUntil
          ? `Group "${input.group.name}" is paused until ${policy.pausedUntil}. Resume it in Usage -> Groups or Group policy to continue.`
          : `Group "${input.group.name}" is paused. Resume it in Usage -> Groups or Group policy to continue.`
        : `Model "${input.modelSelection.model}" on "${input.modelSelection.instanceId}" is blocked by group "${input.group.name}" policy (${evaluation.reason ?? "blocked"}). Choose an allowed model or update the group policy.`;
    return {
      policy,
      evaluation,
      modelSelection,
      blockedMessage,
      warningMessage: null,
      throttled,
    };
  }
  return {
    policy,
    evaluation,
    modelSelection,
    blockedMessage: null,
    warningMessage: evaluation.decision === "warn" ? (evaluation.reason ?? null) : null,
    throttled,
  };
}
