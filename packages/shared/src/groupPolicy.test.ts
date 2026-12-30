import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadGroupPolicy } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  evaluateModelAgainstGroupPolicy,
  isThreadSettledForBulkOrAuto,
  resolveEffectiveGroupPolicy,
} from "./groupPolicy.ts";

const makePolicy = (overrides: Partial<ThreadGroupPolicy> = {}): ThreadGroupPolicy => ({
  mode: "inherit",
  modelRules: {},
  effortCeiling: null,
  autoRoutingDefault: false,
  defaultModelSelection: null,
  ...overrides,
});

const nestedGroup: ThreadGroup = {
  id: "leaf",
  name: "Leaf",
  parents: [
    { id: "root", name: "Root" },
    { id: "mid", name: "Mid" },
  ],
};

describe("resolveEffectiveGroupPolicy", () => {
  it("returns empty defaults when group or policies are absent", () => {
    expect(resolveEffectiveGroupPolicy(null, {})).toMatchObject({
      mode: "inherit",
      modelRules: {},
      effortCeiling: null,
      autoRoutingDefault: false,
      defaultModelSelection: null,
      overriddenByGroupId: null,
      appliedChainGroupIds: [],
    });
  });

  it("merges inherited rules with closer descendants winning", () => {
    const selectionMid = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    };
    const effective = resolveEffectiveGroupPolicy(nestedGroup, {
      root: makePolicy({
        modelRules: {
          "codex:expensive": "block",
          "claude:sonnet": "warn",
          "shared-slug": "block",
        },
        effortCeiling: "medium",
        autoRoutingDefault: true,
      }),
      mid: makePolicy({
        modelRules: {
          "claude:sonnet": "allow",
        },
        defaultModelSelection: selectionMid,
      }),
      leaf: makePolicy({
        modelRules: {
          "shared-slug": "warn",
        },
        effortCeiling: "high",
      }),
    });

    expect(effective.mode).toBe("inherit");
    expect(effective.overriddenByGroupId).toBeNull();
    expect(effective.appliedChainGroupIds).toEqual(["leaf", "mid", "root"]);
    expect(effective.modelRules).toEqual({
      "codex:expensive": "block",
      "claude:sonnet": "allow",
      "shared-slug": "warn",
    });
    expect(effective.effortCeiling).toBe("high");
    expect(effective.defaultModelSelection).toEqual(selectionMid);
  });

  it("stops immediately at Full Override (2B) so ancestor rules never leak", () => {
    const effective = resolveEffectiveGroupPolicy(nestedGroup, {
      root: makePolicy({
        modelRules: {
          "codex:blocked-parent": "block",
          "claude:warn-parent": "warn",
        },
        effortCeiling: "low",
        autoRoutingDefault: true,
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "parent-model",
        },
      }),
      mid: makePolicy({
        mode: "override",
        modelRules: {
          "codex:mid-rule": "warn",
        },
        effortCeiling: "max",
        autoRoutingDefault: false,
      }),
      leaf: makePolicy({
        mode: "inherit",
        modelRules: {
          "codex:leaf-rule": "allow",
        },
      }),
    });

    expect(effective.mode).toBe("override");
    expect(effective.overriddenByGroupId).toBe("mid");
    expect(effective.appliedChainGroupIds).toEqual(["leaf", "mid"]);
    expect(effective.modelRules).toEqual({
      "codex:mid-rule": "warn",
      "codex:leaf-rule": "allow",
    });
    expect(effective.effortCeiling).toBe("max");
    expect(effective.defaultModelSelection).toBeNull();
    expect(evaluateModelAgainstGroupPolicy(effective, "codex", "blocked-parent").decision).toBe(
      "allow",
    );
  });
});

describe("evaluateModelAgainstGroupPolicy", () => {
  it("supports allow, warn, block with qualified key precedence and effort clamping", () => {
    const policy = resolveEffectiveGroupPolicy(
      { id: "g1", name: "G1" },
      {
        g1: makePolicy({
          modelRules: {
            "opus-4": "block",
            "claude:opus-4": "warn",
            "codex:forbidden": "block",
          },
          effortCeiling: "high",
        }),
      },
    );

    expect(evaluateModelAgainstGroupPolicy(policy, "claude", "opus-4", "max")).toEqual({
      decision: "warn",
      reason: 'Soft warning from group policy rule "claude:opus-4".',
      effortClamped: "high",
    });
    expect(evaluateModelAgainstGroupPolicy(policy, "other", "opus-4", "medium")).toEqual({
      decision: "block",
      reason: 'Blocked by group policy rule "opus-4".',
    });
    expect(evaluateModelAgainstGroupPolicy(policy, "codex", "forbidden")).toEqual({
      decision: "block",
      reason: 'Blocked by group policy rule "codex:forbidden".',
    });
    expect(evaluateModelAgainstGroupPolicy(policy, "codex", "gpt-5", "max")).toEqual({
      decision: "allow",
      effortClamped: "high",
    });
    expect(evaluateModelAgainstGroupPolicy(policy, "codex", "gpt-5", "low")).toEqual({
      decision: "allow",
    });
  });
});

describe("isThreadSettledForBulkOrAuto", () => {
  it("ignores settled, archived, and deleted threads", () => {
    expect(
      isThreadSettledForBulkOrAuto({
        settledOverride: "settled",
        archivedAt: null,
        deletedAt: null,
      }),
    ).toBe(true);
    expect(
      isThreadSettledForBulkOrAuto({
        settledOverride: "active",
        archivedAt: "2026-05-01T00:00:00.000Z",
        deletedAt: null,
      }),
    ).toBe(true);
    expect(
      isThreadSettledForBulkOrAuto({
        settledOverride: null,
        archivedAt: null,
        deletedAt: "2026-05-01T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      isThreadSettledForBulkOrAuto({
        settledOverride: "active",
        archivedAt: null,
        deletedAt: null,
      }),
    ).toBe(false);
    expect(
      isThreadSettledForBulkOrAuto({ settledOverride: null, archivedAt: null, deletedAt: null }),
    ).toBe(false);
    expect(isThreadSettledForBulkOrAuto({})).toBe(false);
  });
});
