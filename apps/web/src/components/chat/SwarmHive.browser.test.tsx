import { ThreadId } from "@t3tools/contracts";
import { it, expect, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import appCss from "../../index.css?inline";
import { render } from "../../../test/render";
import { HiveTimeline } from "./SwarmHive";
import type { HiveEvent } from "./swarmHiveModel";

it("keeps a keyboard-selected frame while new posts arrive, then opens the worker from Live", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const worker = {
    id: "worker",
    name: "@worker",
    role: "worker",
    threadId: ThreadId.make("worker"),
  };
  const verifier = {
    id: "review",
    name: "@qa",
    role: "verifier",
    threadId: ThreadId.make("review"),
  };
  const events: HiveEvent[] = [
    { id: "w", at: 1, change: { kind: "status", members: [worker], status: "running" } },
    { id: "v", at: 2, change: { kind: "status", members: [verifier], status: "running" } },
    {
      id: "post",
      at: 3,
      change: {
        kind: "post",
        from: verifier,
        mentions: ["worker"],
        channel: "main",
        text: "@worker Changes requested.",
      },
    },
  ];
  const open = vi.fn();
  const view = (live: HiveEvent[]) => (
    <div className="max-w-2xl bg-background p-4 text-foreground">
      <HiveTimeline live={live} onOpenWorker={open} />
    </div>
  );
  await using screen = await render(view(events));
  const slider = screen.getByRole("slider", { name: "Swarm timeline" });
  (slider.element() as HTMLInputElement).focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(screen.getByText("Verifier finding")).not.toBeInTheDocument();
  await screen.rerender(
    view([
      ...events,
      { id: "finish", at: 4, change: { kind: "status", members: [worker], status: "completed" } },
    ]),
  );
  await expect.element(screen.getByRole("status")).toHaveTextContent("2 / 3");
  await screen.getByRole("button", { name: "Live" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("4 / 4");
  await expect.element(screen.getByText("@worker Changes requested.")).toBeVisible();
  await page.screenshot({ path: "__screenshots__/swarm-hive-live.png" });
  await screen.getByRole("button", { name: /@worker.*Done/ }).click();
  expect(open).toHaveBeenCalledWith(worker.threadId, "primary");
});
