import { StrictMode } from "react";
import {
  IsoDateTime,
  RunId,
  zeroTokenSaverAccounting,
  type ThreadWorkflowState,
  type TokenSaverAccountingSummary,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import stylesheet from "~/index.css?inline";
import { render } from "../../../test/render";
import { Button } from "../ui/button";
import { TooltipProvider } from "../ui/tooltip";
import { KyotoRainRadioMiniPlayer } from "./KyotoRainRadio";
import { ThreadWorkflowStatusBar } from "./ThreadDetailsWorkflow";

const NOW = IsoDateTime.make("2026-12-19T20:15:00.000Z");

function mountStylesheet() {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  return {
    [Symbol.dispose]: () => {
      style.remove();
      vi.restoreAllMocks();
      document.documentElement.classList.remove("dark");
    },
  };
}

function makeWorstCaseWorkflow(overrides?: Partial<ThreadWorkflowState>): ThreadWorkflowState {
  return {
    stage: "BUILD",
    interruptedStage: null,
    auto: true,
    repairRound: 3,
    ownerRunId: RunId.make("run-main-worst"),
    planOnly: false,
    outcome: "Ship Kyoto Rain Radio and single-row workflow bar cleanly",
    scope: "apps/server + apps/web",
    acceptanceChecks: [
      {
        id: "W1",
        description: "Single-row collapsed bar with zero overflow at 390px and 920px",
        owner: "Helium",
        required: true,
        status: "passed",
        evidence: "Verified height <= 36px",
        verifiedAt: NOW,
        verifiedByRunId: RunId.make("run-main-worst"),
        verifiedRound: 3,
      },
      {
        id: "W2",
        description: "Range endpoint serves all 6 allowlisted tracks",
        owner: "Audio",
        required: true,
        status: "pending",
        evidence: null,
        verifiedAt: null,
        verifiedByRunId: null,
        verifiedRound: null,
      },
    ],
    workers: [
      {
        workerId: "w-helium",
        name: "Helium",
        origin: "app_owned",
        scope: "audit",
        role: "review",
        provider: "antigravity",
        selectedProvider: "antigravity",
        selectedModel: "gemini-helium",
        selectedEffort: "high",
        executedModel: "gemini-helium-high",
        executedEffort: "high",
        executionStatus: "completed",
        status: "completed",
        updatedAt: NOW,
        usage: { usageStatus: "complete", inputTokens: 12000, outputTokens: 1800 },
        delegationContext: { toolBytes: 24000, handoffBytes: 3200 },
      },
      {
        workerId: "w-audio",
        name: "Audio",
        origin: "app_owned",
        scope: "server",
        role: "implementation",
        provider: "vault-9router",
        selectedProvider: "vault-9router",
        selectedModel: "deepseek-v4.1-flash-fast",
        selectedEffort: "max",
        executedModel: "deepseek-v4.1-flash-fast",
        executedEffort: "max",
        executionStatus: "running",
        status: "active",
        updatedAt: NOW,
        usage: { usageStatus: "partial", inputTokens: 9000, outputTokens: 1200 },
      },
    ],
    findings: [],
    observations: ["Using single-row hairline layout"],
    acceptedPlans: [],
    satisfiedStages: ["FRAME", "EXPLORE"],
    designDecision: "below_composer_right_dock",
    deliverable: "Compact single-row bar with Kyoto Rain Radio",
    blocker: null,
    createdAt: NOW,
    updatedAt: NOW,
    usageTurns: [
      {
        turnId: "t-parent",
        workerId: null,
        usageStatus: "complete",
        inputTokens: 4500,
        outputTokens: 600,
      },
    ],
    ...overrides,
  };
}

const SAVED_ACCOUNTING: TokenSaverAccountingSummary = {
  ...zeroTokenSaverAccounting(),
  confirmedCount: 4,
  grossSavedTokens: 15000,
  retrievedTokens: 3000,
  netSavedTokens: 12000,
  originalTokens: 19000,
  compressedTokens: 4000,
};

const TEST_CATALOG = {
  available: true,
  tracks: [
    {
      num: "01",
      file: "01-cherry-blossom-koto-lofi.mp3",
      mime: "audio/mpeg",
      title: "Japanese Lofi Koto - Cherry Blossom",
      short: "Cherry Blossom Koto",
      artist: "BMNC",
      license: "CC BY-ND 4.0",
      duration: 177.31,
      mood: "Lofi koto beat",
      size: 1234,
      available: true,
      url: "/api/kyoto-rain-radio/audio/01-cherry-blossom-koto-lofi.mp3",
    },
  ],
  rain: {
    num: "R",
    file: "rain-chishakuin-temple-kyoto.ogg",
    mime: "audio/ogg",
    title: "Chishakuin Temple Rain (Kyoto)",
    short: "Chishakuin Rain",
    artist: "OR poiesis",
    license: "CC BY-SA 3.0",
    duration: 182.59,
    mood: "Real Kyoto temple rain on stones",
    size: 5678,
    available: true,
    url: "/api/kyoto-rain-radio/audio/rain-chishakuin-temple-kyoto.ogg",
  },
};

describe("ThreadWorkflowStatusBar compact single-row invariants (INV-WF1, INV-WF2)", () => {
  it.each([
    { width: 390, theme: "dark" },
    { width: 920, theme: "dark" },
    { width: 390, theme: "light" },
    { width: 920, theme: "light" },
  ] as const)(
    "fits one hairline row <= 36px with zero horizontal overflow at $width px ($theme)",
    async ({ width, theme }) => {
      using _style = mountStylesheet();
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(TEST_CATALOG));
      document.documentElement.classList.toggle("dark", theme === "dark");
      await page.viewport(width, 640);

      await using screen = await render(
        <StrictMode>
          <TooltipProvider>
            <div className="bg-background p-2 text-foreground">
              <div className="overflow-hidden rounded-xl border border-border/70">
                <ThreadWorkflowStatusBar
                  workflowState={makeWorstCaseWorkflow()}
                  tokenSaver={SAVED_ACCOUNTING}
                  onAssistantModeChange={() => {}}
                  trailingDock={<KyotoRainRadioMiniPlayer httpBaseUrl="http://127.0.0.1:1" />}
                  action={
                    <Button variant="ghost-muted" size="micro">
                      Hive
                    </Button>
                  }
                />
              </div>
            </div>
          </TooltipProvider>
        </StrictMode>,
      );

      const bar = document.querySelector<HTMLElement>("[data-thread-workflow-status-bar]")!;
      expect(bar).not.toBeNull();
      await expect.poll(() => bar.querySelector("[data-kyoto-radio-pill]")).not.toBeNull();
      expect(bar.getBoundingClientRect().height).toBeLessThanOrEqual(36);
      expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
      expect(bar.querySelector("[data-workflow-stage-badge]")?.textContent).toContain("BUILD");
      expect(bar.querySelector("[data-workflow-auto-badge]")).toBeNull();
      const assistantToggle = bar.querySelector<HTMLButtonElement>(
        '[data-workflow-assistant-mode="off"]',
      );
      expect(assistantToggle).not.toBeNull();
      expect(assistantToggle?.getAttribute("aria-checked")).toBe("false");
      expect(assistantToggle?.getAttribute("aria-label")).toBe("Assistant mode");
      expect(bar.querySelector("[data-workflow-display-round]")?.textContent).toContain("Round 4");
      expect(bar.querySelector("[data-token-saver-state]")?.textContent).toContain("TokenSaver");
      expect(bar.querySelector("[data-workflow-worker-chip]")).toBeNull();

      await page.screenshot({
        path: `D:/__CODING/open-source/forks/t3code/tmp/workflow-bar-assistant-off-${width}-${theme}.png`,
      });

      await userEvent.click(page.getByRole("button", { name: "Expand workflow details" }));
      const details = document.querySelector<HTMLElement>(
        "[data-thread-workflow-status-bar-details]",
      )!;
      expect(details).not.toBeNull();
      expect(details.querySelector("[data-workflow-worker-chip]")).not.toBeNull();
      expect(details.querySelector("[data-workflow-token-split]")).not.toBeNull();
      expect(details.querySelector("[data-delegation-estimate]")).not.toBeNull();
      expect(details.querySelector("[data-workflow-worker-row]")).not.toBeNull();
      expect(bar.querySelectorAll('[role="switch"][aria-label="Assistant mode"]')).toHaveLength(1);
      expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);

      if (theme === "dark") {
        await page.screenshot({
          path: `D:/__CODING/open-source/forks/t3code/tmp/workflow-bar-expanded-${width}-dark.png`,
        });
      }

      await screen.unmount();
    },
  );

  it("INV-D2: marks BUILD step as skipped when planOnly is true", async () => {
    using _style = mountStylesheet();
    await page.viewport(920, 640);
    await using screen = await render(
      <TooltipProvider>
        <ThreadWorkflowStatusBar
          workflowState={makeWorstCaseWorkflow({ stage: "PROVE", planOnly: true })}
          tokenSaver={SAVED_ACCOUNTING}
        />
      </TooltipProvider>,
    );
    const buildStep = document.querySelector('[data-workflow-step="BUILD"]');
    expect(buildStep?.getAttribute("data-workflow-step-visual")).toBe("skipped");
    await screen.unmount();
  });

  it("renders all Assistant mode toggle states (off, on, pending, disabled) in dark and light themes", async () => {
    using _style = mountStylesheet();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(TEST_CATALOG));
    await page.viewport(920, 640);
    const changes: unknown[] = [];

    for (const theme of ["dark", "light"] as const) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      await using screen = await render(
        <StrictMode>
          <TooltipProvider>
            <div className="flex flex-col gap-3 bg-background p-3 text-foreground">
              <div
                data-testid="state-off"
                className="overflow-hidden rounded-xl border border-border/70"
              >
                <ThreadWorkflowStatusBar
                  workflowState={makeWorstCaseWorkflow({ stage: "DONE", repairRound: 0 })}
                  tokenSaver={zeroTokenSaverAccounting()}
                  onAssistantModeChange={(mode) => changes.push(mode)}
                  trailingDock={<KyotoRainRadioMiniPlayer httpBaseUrl="http://127.0.0.1:1" />}
                  action={
                    <Button variant="ghost-muted" size="micro">
                      Hive 4/4
                    </Button>
                  }
                />
              </div>
              <div
                data-testid="state-on"
                className="overflow-hidden rounded-xl border border-border/70"
              >
                <ThreadWorkflowStatusBar
                  workflowState={makeWorstCaseWorkflow({
                    stage: "DONE",
                    repairRound: 0,
                    assistantMode: { enabled: true, workerModel: "preferred" },
                  })}
                  tokenSaver={SAVED_ACCOUNTING}
                  onAssistantModeChange={(mode) => changes.push(mode)}
                  trailingDock={<KyotoRainRadioMiniPlayer httpBaseUrl="http://127.0.0.1:1" />}
                  action={
                    <Button variant="ghost-muted" size="micro">
                      Hive 4/4
                    </Button>
                  }
                />
              </div>
              <div
                data-testid="state-pending"
                className="overflow-hidden rounded-xl border border-border/70"
              >
                <ThreadWorkflowStatusBar
                  workflowState={makeWorstCaseWorkflow({
                    stage: "BUILD",
                    assistantMode: { enabled: true },
                  })}
                  tokenSaver={zeroTokenSaverAccounting()}
                  onAssistantModeChange={(mode) => changes.push(mode)}
                  assistantModePending
                />
              </div>
              <div
                data-testid="state-disabled"
                className="overflow-hidden rounded-xl border border-border/70"
              >
                <ThreadWorkflowStatusBar
                  workflowState={makeWorstCaseWorkflow({ stage: "FRAME", repairRound: 0 })}
                  tokenSaver={zeroTokenSaverAccounting()}
                />
              </div>
            </div>
          </TooltipProvider>
        </StrictMode>,
      );

      await expect
        .poll(() => document.querySelector('[data-testid="state-off"] [data-kyoto-radio-pill]'))
        .not.toBeNull();

      const offBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="state-off"] [role="switch"]',
      )!;
      const onBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="state-on"] [role="switch"]',
      )!;
      const pendingBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="state-pending"] [role="switch"]',
      )!;
      const disabledBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="state-disabled"] [role="switch"]',
      )!;

      expect(offBtn.getAttribute("aria-checked")).toBe("false");
      expect(offBtn.disabled).toBe(false);
      expect(onBtn.getAttribute("aria-checked")).toBe("true");
      expect(onBtn.disabled).toBe(false);
      expect(pendingBtn.getAttribute("aria-busy")).toBe("true");
      expect(pendingBtn.disabled).toBe(true);
      expect(disabledBtn.getAttribute("aria-checked")).toBe("false");
      expect(disabledBtn.disabled).toBe(true);

      await page.screenshot({
        path: `D:/__CODING/open-source/forks/t3code/tmp/workflow-bar-states-${theme}.png`,
      });

      if (theme === "dark") {
        await userEvent.click(offBtn);
        await userEvent.click(onBtn);
        expect(changes).toEqual([{ enabled: true }, { enabled: false, workerModel: "preferred" }]);
      }

      await screen.unmount();
    }
  });
});
