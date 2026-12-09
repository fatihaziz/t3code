import { StrictMode } from "react";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { TooltipProvider } from "../ui/tooltip";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-efficient-context"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup() {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  updateClientSettings({ efficientContextLimitTokens: 180_000 });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => {
      anchor.remove();
      updateClientSettings({ efficientContextLimitTokens: 180_000 });
      useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
    },
  };
}

function PopoverHarness({ fixture }: { readonly fixture: ReturnType<typeof setup> }) {
  return (
    <StrictMode>
      <TooltipProvider>
        <ChatCanvasContext
          value={{
            container,
            lane: { padding: 48, minChatWidth: 640 },
            layout: resolveChatCanvasLayout({ container, preview: null }),
            previewKey: null,
            measureDetailsCard: () => {},
            detailsCardTopInset: 0,
            preferredDetailsCard: placement,
            detailsCardPlacement: null,
          }}
        >
          <ThreadDetailsCard
            threadRef={threadRef}
            anchor={fixture.anchor}
            handle={fixture.handle}
            contentKey="context"
          >
            {() => (
              <ThreadDetailsContext
                usage={{
                  usedTokens: 113_000,
                  maxTokens: 1_000_000,
                  remainingTokens: 887_000,
                  usedPercentage: 11.3,
                  remainingPercentage: 88.7,
                  autoCompactThreshold: 670_000,
                  updatedAt: "2026-12-09T00:00:00.000Z",
                }}
              />
            )}
          </ThreadDetailsCard>
        </ChatCanvasContext>
      </TooltipProvider>
    </StrictMode>
  );
}

describe("ThreadDetailsContext efficient limit inline editor", () => {
  it("edits the efficient limit inline inside the popover and persists to client settings", async () => {
    using fixture = setup();
    await using _screen = await act(async () => render(<PopoverHarness fixture={fixture} />));

    const editButton = page.getByRole("button", { name: "Edit efficient context limit (180k)" });
    await expect.element(editButton).toBeVisible();
    await editButton.click();

    const input = page.getByRole("textbox", { name: "Efficient context limit" });
    await expect.element(input).toBeVisible();
    await expect.element(input).toHaveFocus();

    await userEvent.fill(input, "200k");
    await userEvent.keyboard("{Enter}");

    const updatedButton = page.getByRole("button", {
      name: "Edit efficient context limit (200k)",
    });
    await expect.element(updatedButton).toBeVisible();
    expect(getClientSettings().efficientContextLimitTokens).toBe(200_000);
  });

  it("enters edit mode when clicking the Efficient row label and keeps the popover open on Escape", async () => {
    using fixture = setup();
    await using _screen = await act(async () => render(<PopoverHarness fixture={fixture} />));

    await page.getByText("Efficient", { exact: true }).click();

    const input = page.getByRole("textbox", { name: "Efficient context limit" });
    await expect.element(input).toBeVisible();
    await expect.element(input).toHaveFocus();

    await userEvent.fill(input, "250k");
    await userEvent.keyboard("{Escape}");

    const originalButton = page.getByRole("button", {
      name: "Edit efficient context limit (180k)",
    });
    await expect.element(originalButton).toBeVisible();
    expect(getClientSettings().efficientContextLimitTokens).toBe(180_000);
  });
});
