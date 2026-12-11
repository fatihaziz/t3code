import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";

import {
  formatT3CodeWorkflowStatusBlock,
  formatThreadWorkflowTurnReminder,
  isMainServerWorkflowThread,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  THREAD_WORKFLOW_NOT_STARTED_REMINDER,
  t3AcpPromptWithInstructions,
  t3CodeOrchestrationSections,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
  threadWorkflowTurnReminderForTurn,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(t3OrchestrationSystemPrompt(true, true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(t3OrchestrationSystemPrompt(true, false), "## T3 Code devices");
    assert.isUndefined(t3OrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## T3 Code devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = { interactionMode: "default", hasT3Mcp: true, hasDeviceTools: false } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "`workflow_phase`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});

describe("T3 session hygiene and handoff instructions", () => {
  it("stays under Codex's 4,000-byte per-section cap and reaches every provider builder", () => {
    for (const nativeSubagents of [true, false]) {
      const sections = t3CodeOrchestrationSections(nativeSubagents);
      for (const section of sections) {
        assert.isAtMost(Buffer.byteLength(section, "utf8"), 4_000);
      }
      const hygiene = sections.find((section) =>
        section.startsWith("### Session hygiene and handoff"),
      );
      assert.isDefined(hygiene);
      assert.include(hygiene, "180K–200K");
      assert.include(hygiene, "Technical decisions");
      assert.include(hygiene, "git diff");
      assert.include(hygiene, "Ghost Reverts");
    }

    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "### Session hygiene and handoff");
    assert.include(t3OrchestrationSystemPrompt(true, false), "### Session hygiene and handoff");
    assert.include(
      t3AcpPromptWithInstructions({
        prompt: "Continue.",
        state: { interactionMode: "default", hasT3Mcp: true, hasDeviceTools: false },
      }),
      "### Session hygiene and handoff",
    );
    assert.include(
      t3OrchestrationPrompt({
        prompt: "Continue.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      }),
      "### Session hygiene and handoff",
    );
  });

  it("clarifies workflow_phase vs t3_workflow and instructs unconditional main-thread tracking", () => {
    for (const nativeSubagents of [true, false]) {
      const joined = t3CodeOrchestrationSections(nativeSubagents).join("\n\n");
      assert.include(
        joined,
        "Ordinary coding tasks need no other T3 tools beyond `workflow_phase`.",
      );
      assert.include(joined, "Durable Labs workflows (`t3_workflow`) only when asked.");
      assert.include(
        joined,
        "Never switch unasked or fall back to native tools, `t3_workflow` or CLIs.",
      );
      assert.include(
        joined,
        'On every main server thread task (coding, debugging, research, planning, or multi-step work), call `workflow_phase` (`action: "frame"`) first',
      );
      for (const section of t3CodeOrchestrationSections(nativeSubagents)) {
        assert.isAtMost(Buffer.byteLength(section, "utf8"), 4_000);
      }
    }
  });
});

describe("thread workflow turn reminder", () => {
  const rootThreadId = ThreadId.make("thread-root");
  const childThreadId = ThreadId.make("thread-child");
  const mainThread = (
    workflowState: {
      readonly stage: "FRAME" | "EXPLORE" | "BUILD" | "PROVE" | "BLOCKED" | "DONE";
      readonly repairRound: number;
    } | null = null,
  ) => ({
    id: rootThreadId,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId,
    },
    workflowState,
  });

  it("formats not-started, active stage, and DONE states consistently", () => {
    assert.equal(formatThreadWorkflowTurnReminder(null), THREAD_WORKFLOW_NOT_STARTED_REMINDER);
    assert.equal(formatThreadWorkflowTurnReminder(undefined), THREAD_WORKFLOW_NOT_STARTED_REMINDER);
    assert.equal(
      formatThreadWorkflowTurnReminder({ stage: "BUILD", repairRound: 2 }),
      "Thread workflow: active at BUILD (round 2). Keep progress updated via workflow_phase and call complete once checks pass.",
    );
    assert.isNull(formatThreadWorkflowTurnReminder({ stage: "DONE", repairRound: 0 }));
    assert.equal(
      formatT3CodeWorkflowStatusBlock("Thread workflow: active at FRAME (round 0)."),
      "<t3_code_workflow_status>Thread workflow: active at FRAME (round 0).</t3_code_workflow_status>",
    );
  });

  it("targets main and forked threads with T3 MCP, skipping subagents, slash commands, resume, and DONE", () => {
    assert.equal(
      threadWorkflowTurnReminderForTurn({
        hasT3Mcp: true,
        appThread: mainThread(null),
        messageText: "Fix the bug",
      }),
      THREAD_WORKFLOW_NOT_STARTED_REMINDER,
    );
    assert.equal(
      threadWorkflowTurnReminderForTurn({
        hasT3Mcp: true,
        appThread: {
          lineage: {
            parentThreadId: rootThreadId,
            relationshipToParent: "fork",
            rootThreadId,
          },
          workflowState: { stage: "PROVE", repairRound: 1 },
        },
        messageText: "Verify fix",
      }),
      "Thread workflow: active at PROVE (round 1). Keep progress updated via workflow_phase and call complete once checks pass.",
    );
    assert.isNull(
      threadWorkflowTurnReminderForTurn({
        hasT3Mcp: false,
        appThread: mainThread(null),
        messageText: "Fix the bug",
      }),
    );
    assert.isNull(
      threadWorkflowTurnReminderForTurn({
        hasT3Mcp: true,
        appThread: mainThread({ stage: "DONE", repairRound: 0 }),
        messageText: "Thanks",
      }),
    );
    assert.isNull(
      threadWorkflowTurnReminderForTurn({
        hasT3Mcp: true,
        appThread: mainThread(null),
        messageText: "  /swarm implement fix",
      }),
    );
    assert.isNull(
      threadWorkflowTurnReminderForTurn({
        hasT3Mcp: true,
        appThread: mainThread(null),
        messageText: "Fix the bug",
        resume: true,
      }),
    );
    for (const nonMain of [
      {
        parentThreadId: rootThreadId,
        relationshipToParent: "subagent" as const,
        rootThreadId,
      },
      {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: childThreadId,
        workflowStep: true,
      },
      {
        parentThreadId: rootThreadId,
        relationshipToParent: null,
        rootThreadId,
        sideChat: true,
      },
    ]) {
      assert.isFalse(isMainServerWorkflowThread({ lineage: nonMain }));
      assert.isNull(
        threadWorkflowTurnReminderForTurn({
          hasT3Mcp: true,
          appThread: { lineage: nonMain, workflowState: null },
          messageText: "Subtask",
        }),
      );
    }
  });
});
