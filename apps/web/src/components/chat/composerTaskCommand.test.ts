import { describe, expect, it } from "vite-plus/test";
import {
  delegationPrompt,
  nativeTaskCommand,
  offersPlanMode,
  parseComposerTaskCommand,
} from "./composerTaskCommand";

describe("composer task commands", () => {
  it("recognizes a leading whole command and keeps its multiline task", () => {
    expect(parseComposerTaskCommand(" /PLAN\tmap this\nthen that ")).toEqual({
      name: "plan",
      task: "map this\nthen that",
    });
    for (const name of ["plan", "swarm", "orchestrate"]) {
      expect(parseComposerTaskCommand(`/${name} `)).toEqual({ name, task: "" });
      expect(parseComposerTaskCommand(`use /${name} now`)).toBeNull();
      expect(parseComposerTaskCommand(`/${name}/notes.md`)).toBeNull();
      expect(parseComposerTaskCommand(`/${name}-review`)).toBeNull();
    }
  });

  it("offers the mode for supported providers and leaves unsupported providers' commands alone", () => {
    expect(offersPlanMode(undefined)).toBe(false);
    expect(offersPlanMode({ showInteractionModeToggle: false })).toBe(false);
    expect(offersPlanMode({ showInteractionModeToggle: true })).toBe(true);
    expect(offersPlanMode({})).toBe(true);
    expect(nativeTaskCommand("plan", true, [{ name: "plan" }])).toBe(false);
    expect(nativeTaskCommand("plan", false, [{ name: "plan" }])).toBe(true);
    expect(nativeTaskCommand("swarm", true, [{ name: "Swarm" }])).toBe(true);
    expect(nativeTaskCommand("swarm", true, [])).toBe(false);
  });

  it("requests real T3 delegation and allows the swarm route to use native workers", () => {
    for (const name of ["swarm", "orchestrate"] as const) {
      const prompt = delegationPrompt(name, "Audit\nthe checkout");
      expect(prompt).toContain("delegate_task");
      expect(prompt.endsWith("\n\nAudit\nthe checkout")).toBe(true);
      expect(prompt.includes("native swarm")).toBe(name === "swarm");
    }
  });
});
