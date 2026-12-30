/**
 * Pure thread-group policy resolution (2B Full Override + 3-state allow/warn/block),
 * effort ceiling clamping, and settled-thread guardrail for bulk/auto operations.
 */

import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ThreadGroup, threadGroupPath } from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadGroupEffortCeiling,
  ThreadGroupModelPolicyState,
  ThreadGroupPolicy,
  ThreadGroupPolicyMode,
} from "@t3tools/contracts/settings";

const EFFORT_RANK: Readonly<Record<ThreadGroupEffortCeiling, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  max: 3,
};

export interface EffectiveGroupPolicy {
  readonly mode: ThreadGroupPolicyMode;
  readonly modelRules: Readonly<Record<string, ThreadGroupModelPolicyState>>;
  readonly effortCeiling: ThreadGroupEffortCeiling | null;
  readonly autoRoutingDefault: boolean;
  readonly defaultModelSelection: ModelSelection | null;
  readonly overriddenByGroupId: string | null;
  readonly appliedChainGroupIds: ReadonlyArray<string>;
}

export interface ModelPolicyEvaluation {
  readonly decision: ThreadGroupModelPolicyState;
  readonly reason?: string;
  readonly effortClamped?: ThreadGroupEffortCeiling;
}

export interface SettledGuardThread {
  readonly settledOverride?: "settled" | "active" | null;
  readonly archivedAt?: unknown;
  readonly deletedAt?: unknown;
}

/**
 * Walks `threadGroupPath(group)` from leaf up to root.
 * Stops immediately at the first node whose policy sets `mode === "override"`
 * (2B Full Override: no ancestor rules, ceilings, or defaults leak through).
 * Otherwise merges rules with closer descendants winning per model key.
 */
export function resolveEffectiveGroupPolicy(
  group: ThreadGroup | null | undefined,
  policiesByGroupId: Readonly<Record<string, ThreadGroupPolicy | undefined>>,
): EffectiveGroupPolicy {
  if (!group) {
    return {
      mode: "inherit",
      modelRules: {},
      effortCeiling: null,
      autoRoutingDefault: false,
      defaultModelSelection: null,
      overriddenByGroupId: null,
      appliedChainGroupIds: [],
    };
  }

  const path = threadGroupPath(group);
  const chainLeafFirst: Array<{ readonly id: string; readonly policy: ThreadGroupPolicy }> = [];
  let overriddenByGroupId: string | null = null;

  for (let i = path.length - 1; i >= 0; i -= 1) {
    const node = path[i]!;
    const policy = policiesByGroupId[node.id];
    if (!policy) continue;
    chainLeafFirst.push({ id: node.id, policy });
    if (policy.mode === "override") {
      overriddenByGroupId = node.id;
      break;
    }
  }

  if (chainLeafFirst.length === 0) {
    return {
      mode: "inherit",
      modelRules: {},
      effortCeiling: null,
      autoRoutingDefault: false,
      defaultModelSelection: null,
      overriddenByGroupId: null,
      appliedChainGroupIds: [],
    };
  }

  // Merge from farthest included ancestor down to leaf so closer descendant wins.
  const modelRules: Record<string, ThreadGroupModelPolicyState> = {};
  for (let i = chainLeafFirst.length - 1; i >= 0; i -= 1) {
    const { policy } = chainLeafFirst[i]!;
    for (const [key, state] of Object.entries(policy.modelRules)) {
      modelRules[key] = state;
    }
  }

  let effortCeiling: ThreadGroupEffortCeiling | null = null;
  let defaultModelSelection: ModelSelection | null = null;
  for (const { policy } of chainLeafFirst) {
    if (effortCeiling === null && policy.effortCeiling !== null) {
      effortCeiling = policy.effortCeiling;
    }
    if (defaultModelSelection === null && policy.defaultModelSelection !== null) {
      defaultModelSelection = policy.defaultModelSelection;
    }
  }

  const closestPolicy = chainLeafFirst[0]!.policy;
  return {
    mode: overriddenByGroupId !== null ? "override" : "inherit",
    modelRules,
    effortCeiling,
    autoRoutingDefault: closestPolicy.autoRoutingDefault,
    defaultModelSelection,
    overriddenByGroupId,
    appliedChainGroupIds: chainLeafFirst.map((entry) => entry.id),
  };
}

export function clampEffortToCeiling(
  effort: ThreadGroupEffortCeiling,
  ceiling: ThreadGroupEffortCeiling | null,
): { readonly effort: ThreadGroupEffortCeiling; readonly clamped: boolean } {
  if (ceiling === null) return { effort, clamped: false };
  if (EFFORT_RANK[effort] > EFFORT_RANK[ceiling]) {
    return { effort: ceiling, clamped: true };
  }
  return { effort, clamped: false };
}

export function evaluateModelAgainstGroupPolicy(
  policy: EffectiveGroupPolicy,
  providerInstanceId: string,
  model: string,
  effort?: ThreadGroupEffortCeiling | null,
): ModelPolicyEvaluation {
  const qualifiedKey = `${providerInstanceId}:${model}`;
  const matchedKey = Object.hasOwn(policy.modelRules, qualifiedKey)
    ? qualifiedKey
    : Object.hasOwn(policy.modelRules, model)
      ? model
      : null;

  const decision: ThreadGroupModelPolicyState =
    matchedKey === null ? "allow" : policy.modelRules[matchedKey]!;

  const clampedResult =
    effort !== undefined && effort !== null
      ? clampEffortToCeiling(effort, policy.effortCeiling)
      : null;

  const reason =
    decision === "block"
      ? `Blocked by group policy rule "${matchedKey}".`
      : decision === "warn"
        ? `Soft warning from group policy rule "${matchedKey}".`
        : undefined;

  return {
    decision,
    ...(reason !== undefined ? { reason } : {}),
    ...(clampedResult?.clamped ? { effortClamped: clampedResult.effort } : {}),
  };
}

/**
 * Settled, archived, and deleted threads are always ignored by bulk apply
 * and automatic model routing.
 */
export function isThreadSettledForBulkOrAuto(thread: SettledGuardThread): boolean {
  return (
    thread.settledOverride === "settled" ||
    (thread.archivedAt !== null && thread.archivedAt !== undefined) ||
    (thread.deletedAt !== null && thread.deletedAt !== undefined)
  );
}
