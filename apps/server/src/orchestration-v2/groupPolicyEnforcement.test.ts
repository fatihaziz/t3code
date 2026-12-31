import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadGroupId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroupPolicy } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { evaluateGroupPolicyForModelSelection } from "./groupPolicyEnforcement.ts";

const nowMs = Date.parse("2026-05-10T12:00:00.000Z");
const futureIso = "2026-05-10T14:00:00.000Z";
const pastIso = "2026-05-10T10:00:00.000Z";

const group: ThreadGroup = {
  id: ThreadGroupId.make("grp-alpha"),
  name: "Alpha",
};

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

const makeSelection = (options?: ModelSelection["options"]): ModelSelection => ({
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5",
  ...(options !== undefined ? { options } : {}),
});

describe("evaluateGroupPolicyForModelSelection", () => {
  it("passes through when disabled, ungrouped, or policies are empty", () => {
    const selection = makeSelection([{ id: "reasoningEffort", value: "high" }]);

    expect(
      evaluateGroupPolicyForModelSelection({
        settings: { threadGroupsEnabled: false, threadGroupPolicies: {} },
        group,
        modelSelection: selection,
        nowMs,
      }),
    ).toMatchObject({
      policy: null,
      evaluation: null,
      modelSelection: selection,
      blockedMessage: null,
      warningMessage: null,
      throttled: false,
    });

    expect(
      evaluateGroupPolicyForModelSelection({
        settings: { threadGroupsEnabled: true, threadGroupPolicies: {} },
        group,
        modelSelection: selection,
        nowMs,
      }),
    ).toMatchObject({
      policy: null,
      blockedMessage: null,
      throttled: false,
    });
  });

  it("blocks active manual and timed pauses with group name, expiry, and resume hint", () => {
    const selection = makeSelection();

    const manual = evaluateGroupPolicyForModelSelection({
      settings: {
        threadGroupsEnabled: true,
        threadGroupPolicies: {
          [ThreadGroupId.make("grp-alpha")]: makePolicy({
            pausedMode: "block",
            pausedUntil: null,
          }),
        },
      },
      group,
      modelSelection: selection,
      nowMs,
    });
    expect(manual.evaluation?.decision).toBe("block");
    expect(manual.blockedMessage).toContain('Group "Alpha" is paused.');
    expect(manual.blockedMessage).toContain("Usage -> Groups");
    expect(manual.blockedMessage).toContain("Group policy");
    expect(manual.throttled).toBe(false);

    const timed = evaluateGroupPolicyForModelSelection({
      settings: {
        threadGroupsEnabled: true,
        threadGroupPolicies: {
          [ThreadGroupId.make("grp-alpha")]: makePolicy({
            pausedMode: "block",
            pausedUntil: futureIso,
          }),
        },
      },
      group,
      modelSelection: selection,
      nowMs,
    });
    expect(timed.evaluation?.decision).toBe("block");
    expect(timed.blockedMessage).toContain('Group "Alpha" is paused until');
    expect(timed.blockedMessage).toContain(futureIso);
    expect(timed.blockedMessage).toContain("Usage -> Groups");
    expect(timed.throttled).toBe(false);
  });

  it("allows traffic after a timed block expires", () => {
    const selection = makeSelection([{ id: "reasoningEffort", value: "high" }]);
    const result = evaluateGroupPolicyForModelSelection({
      settings: {
        threadGroupsEnabled: true,
        threadGroupPolicies: {
          [ThreadGroupId.make("grp-alpha")]: makePolicy({
            pausedMode: "block",
            pausedUntil: pastIso,
          }),
        },
      },
      group,
      modelSelection: selection,
      nowMs,
    });

    expect(result.evaluation?.decision).toBe("allow");
    expect(result.blockedMessage).toBeNull();
    expect(result.warningMessage).toBeNull();
    expect(result.throttled).toBe(false);
    expect(result.modelSelection).toEqual(selection);
  });

  it("clamps reasoningEffort, effort, and thinkingLevel to low when throttled", () => {
    const settings = {
      threadGroupsEnabled: true,
      threadGroupPolicies: {
        [ThreadGroupId.make("grp-alpha")]: makePolicy({
          pausedMode: "throttle",
          pausedUntil: futureIso,
        }),
      },
    };

    for (const optionId of ["reasoningEffort", "effort", "thinkingLevel"] as const) {
      const result = evaluateGroupPolicyForModelSelection({
        settings,
        group,
        modelSelection: makeSelection([{ id: optionId, value: "high" }]),
        nowMs,
      });

      expect(result.blockedMessage).toBeNull();
      expect(result.throttled).toBe(true);
      expect(result.evaluation?.effortClamped).toBe("low");
      expect(result.modelSelection.options).toEqual([{ id: optionId, value: "low" }]);
    }

    const alreadyLow = evaluateGroupPolicyForModelSelection({
      settings,
      group,
      modelSelection: makeSelection([{ id: "thinkingLevel", value: "low" }]),
      nowMs,
    });
    expect(alreadyLow.throttled).toBe(true);
    expect(alreadyLow.modelSelection.options).toEqual([{ id: "thinkingLevel", value: "low" }]);
  });

  it("preserves settled-thread bypass even under active block or throttle", () => {
    const selection = makeSelection([{ id: "thinkingLevel", value: "max" }]);
    const settings = {
      threadGroupsEnabled: true,
      threadGroupPolicies: {
        [ThreadGroupId.make("grp-alpha")]: makePolicy({
          pausedMode: "block",
          pausedUntil: null,
        }),
      },
    };

    for (const thread of [
      { settledOverride: "settled" as const },
      { archivedAt: "2026-05-01T00:00:00.000Z" },
      { deletedAt: "2026-05-01T00:00:00.000Z" },
    ]) {
      const result = evaluateGroupPolicyForModelSelection({
        settings,
        group,
        modelSelection: selection,
        thread,
        nowMs,
      });
      expect(result.policy).toBeNull();
      expect(result.blockedMessage).toBeNull();
      expect(result.throttled).toBe(false);
      expect(result.modelSelection).toEqual(selection);
    }
  });
});
