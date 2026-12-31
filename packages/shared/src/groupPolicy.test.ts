import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ThreadGroupPolicy, ThreadGroupPolicySchema } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  evaluateModelAgainstGroupPolicy,
  isGroupPauseActive,
  isThreadSettledForBulkOrAuto,
  resolveEffectiveGroupPolicy,
} from "./groupPolicy.ts";

const decodeThreadGroupPolicy = Schema.decodeSync(ThreadGroupPolicySchema);

const makePolicy = (overrides: Partial<ThreadGroupPolicy> = {}): ThreadGroupPolicy => ({
  mode: "inherit",
  modelRules: {},
  effortCeiling: null,
  autoRoutingDefault: false,
  defaultModelSelection: null,
  pausedMode: null,
  pausedUntil: null,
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

describe("group pause and throttle policies", () => {
  const nowMs = Date.parse("2026-05-10T12:00:00.000Z");
  const futureIso = "2026-05-10T13:00:00.000Z";
  const pastIso = "2026-05-10T11:00:00.000Z";

  it("evaluates pause activity for manual, timed, expired, invalid, and omitted fields", () => {
    expect(isGroupPauseActive(null, nowMs)).toBe(false);
    expect(isGroupPauseActive({}, nowMs)).toBe(false);
    expect(isGroupPauseActive({ pausedMode: null, pausedUntil: futureIso }, nowMs)).toBe(false);
    expect(isGroupPauseActive({ pausedMode: "block", pausedUntil: null }, nowMs)).toBe(true);
    expect(isGroupPauseActive({ pausedMode: "block" }, nowMs)).toBe(true);
    expect(isGroupPauseActive({ pausedMode: "block", pausedUntil: futureIso }, nowMs)).toBe(true);
    expect(isGroupPauseActive({ pausedMode: "block", pausedUntil: pastIso }, nowMs)).toBe(false);
    expect(
      isGroupPauseActive({ pausedMode: "block", pausedUntil: "2026-05-10T12:00:00.000Z" }, nowMs),
    ).toBe(false);
    expect(isGroupPauseActive({ pausedMode: "throttle", pausedUntil: "not-a-date" }, nowMs)).toBe(
      false,
    );
  });

  it("defaults omitted pause fields when decoding legacy settings JSON", () => {
    const decoded = decodeThreadGroupPolicy({});
    expect(decoded.pausedMode).toBeNull();
    expect(decoded.pausedUntil).toBeNull();
  });

  it("hard-blocks allowed models when manual or active timed block is set", () => {
    const manualBlock = resolveEffectiveGroupPolicy(
      { id: "g1", name: "G1" },
      {
        g1: makePolicy({
          modelRules: { "codex:gpt-5": "allow" },
          pausedMode: "block",
          pausedUntil: null,
        }),
      },
      nowMs,
    );
    expect(manualBlock.pausedMode).toBe("block");
    expect(manualBlock.pausedUntil).toBeNull();
    expect(manualBlock.pausedByGroupId).toBe("g1");
    expect(evaluateModelAgainstGroupPolicy(manualBlock, "codex", "gpt-5", "max", nowMs)).toEqual({
      decision: "block",
      reason: "Group is paused.",
    });

    const timedBlock = resolveEffectiveGroupPolicy(
      { id: "g1", name: "G1" },
      {
        g1: makePolicy({
          modelRules: { "codex:gpt-5": "allow" },
          pausedMode: "block",
          pausedUntil: futureIso,
        }),
      },
      nowMs,
    );
    expect(evaluateModelAgainstGroupPolicy(timedBlock, "codex", "gpt-5", "low", nowMs)).toEqual({
      decision: "block",
      reason: `Group is paused until ${futureIso}.`,
    });

    const expiredBlock = resolveEffectiveGroupPolicy(
      { id: "g1", name: "G1" },
      {
        g1: makePolicy({
          modelRules: { "codex:gpt-5": "allow" },
          pausedMode: "block",
          pausedUntil: futureIso,
        }),
      },
      Date.parse(futureIso),
    );
    expect(expiredBlock.pausedMode).toBeNull();
    expect(expiredBlock.pausedUntil).toBeNull();
    expect(expiredBlock.pausedByGroupId).toBeNull();
    expect(
      evaluateModelAgainstGroupPolicy(expiredBlock, "codex", "gpt-5", "max", Date.parse(futureIso)),
    ).toEqual({
      decision: "allow",
    });
  });

  it("clamps effortCeiling and evaluation effort to low under active manual or timed throttle", () => {
    const manualThrottle = resolveEffectiveGroupPolicy(
      { id: "g1", name: "G1" },
      {
        g1: makePolicy({
          effortCeiling: null,
          pausedMode: "throttle",
          pausedUntil: null,
        }),
      },
      nowMs,
    );
    expect(manualThrottle.effortCeiling).toBe("low");
    expect(manualThrottle.pausedMode).toBe("throttle");
    expect(
      evaluateModelAgainstGroupPolicy(manualThrottle, "codex", "gpt-5", "medium", nowMs),
    ).toEqual({
      decision: "allow",
      effortClamped: "low",
    });
    expect(evaluateModelAgainstGroupPolicy(manualThrottle, "codex", "gpt-5", "low", nowMs)).toEqual(
      {
        decision: "allow",
      },
    );

    const timedThrottle = resolveEffectiveGroupPolicy(
      { id: "g1", name: "G1" },
      {
        g1: makePolicy({
          effortCeiling: "high",
          pausedMode: "throttle",
          pausedUntil: futureIso,
        }),
      },
      nowMs,
    );
    expect(timedThrottle.effortCeiling).toBe("low");
    expect(evaluateModelAgainstGroupPolicy(timedThrottle, "codex", "gpt-5", "max", nowMs)).toEqual({
      decision: "allow",
      effortClamped: "low",
    });
    expect(
      evaluateModelAgainstGroupPolicy(
        { ...timedThrottle, effortCeiling: "high" },
        "codex",
        "gpt-5",
        "medium",
        nowMs,
      ),
    ).toEqual({
      decision: "allow",
      effortClamped: "low",
    });
  });

  it("inherits ancestor pause unless blocked by 2B Full Override", () => {
    const inherited = resolveEffectiveGroupPolicy(
      nestedGroup,
      {
        root: makePolicy({
          pausedMode: "block",
          pausedUntil: futureIso,
        }),
        mid: makePolicy({
          mode: "inherit",
        }),
        leaf: makePolicy({
          mode: "inherit",
          pausedMode: "block",
          pausedUntil: pastIso,
        }),
      },
      nowMs,
    );
    expect(inherited.pausedMode).toBe("block");
    expect(inherited.pausedUntil).toBe(futureIso);
    expect(inherited.pausedByGroupId).toBe("root");

    const overridden = resolveEffectiveGroupPolicy(
      nestedGroup,
      {
        root: makePolicy({
          pausedMode: "block",
          pausedUntil: futureIso,
        }),
        mid: makePolicy({
          mode: "override",
        }),
        leaf: makePolicy({
          mode: "inherit",
        }),
      },
      nowMs,
    );
    expect(overridden.pausedMode).toBeNull();
    expect(overridden.pausedUntil).toBeNull();
    expect(overridden.pausedByGroupId).toBeNull();
    expect(evaluateModelAgainstGroupPolicy(overridden, "codex", "gpt-5", "high", nowMs)).toEqual({
      decision: "allow",
    });
  });
});
