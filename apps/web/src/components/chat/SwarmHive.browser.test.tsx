import styles from "./hive.module.css";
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
  await using screen = await render(view([]));
  const offsets = () =>
    [...screen.container.querySelectorAll(`.${styles.trace}`)].map((path) =>
      Number(path.getAttribute("stroke-dashoffset")),
    );
  expect(offsets()).toEqual([100, 100, 100]);
  await screen.rerender(view(events));
  expect(offsets()).toEqual([100, 100, 100]);
  const route = screen.container.querySelector(`.${styles.routes} path[marker-end]`);
  expect(route?.getBoundingClientRect().width).toBeGreaterThan(0);
  await screen.getByRole("button", { name: "Network", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: /@worker/ })).toBeVisible();
  await screen.getByRole("button", { name: /Message board/ }).click();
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
  await screen.getByRole("button", { name: "Hive", exact: true }).click();
  expect(offsets()).toEqual([50, 50, 50]);
  const trace = screen.container.querySelector(`.${styles.queen} .${styles.trace}`)!;
  const midway = async (from: number, to: number) => {
    const transition = trace
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition &&
          animation.transitionProperty === "stroke-dashoffset",
      );
    expect(transition).toBeDefined();
    transition!.pause();
    transition!.currentTime = Number(transition!.effect!.getTiming().duration) / 2;
    const offset = Number.parseFloat(getComputedStyle(trace).strokeDashoffset);
    expect(offset).toBeGreaterThan(Math.min(from, to));
    expect(offset).toBeLessThan(Math.max(from, to));
    transition!.finish();
    await transition!.finished;
  };
  await midway(100, 50);
  await page.screenshot({ path: "__screenshots__/swarm-hive-live.png" });
  await screen.getByRole("button", { name: /@worker.*Done/ }).click();
  expect(open).toHaveBeenCalledWith(worker.threadId, "primary");
  await screen.rerender(
    view([
      ...events,
      {
        id: "all-done",
        at: 5,
        change: { kind: "status", members: [worker, verifier], status: "completed" },
      },
    ]),
  );
  expect(offsets()).toEqual([0, 0, 0]);
  await midway(50, 0);
  await screen.getByRole("button", { name: "Previous" }).click();
  await midway(0, 100);
});

it("keeps a large swarm readable at desktop and phone widths", async () => {
  const names = [
    "Renderer",
    "Docs",
    "Release tests",
    "Parser",
    "Settings",
    "Timeline",
    "Installer",
  ];
  const live: HiveEvent[] = names.map((name, index) => ({
    id: name,
    at: Date.UTC(2026, 11, 4, 8, index),
    change: {
      kind: "status",
      status: index < 2 ? "running" : "completed",
      members: [{ id: name, name, threadId: ThreadId.make(name), role: "worker" }],
    },
  }));
  const size = { width: window.innerWidth, height: window.innerHeight };
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(size.width, size.height));
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  await page.viewport(920, 600);
  await using screen = await render(
    <div style={{ maxWidth: "860px", padding: "12px" }}>
      <HiveTimeline live={live} onOpenWorker={() => {}} />
    </div>,
  );
  for (const [width, height] of [
    [920, 600],
    [390, 540],
  ] as const) {
    await page.viewport(width, height);
    const graph = screen.container.querySelector(`.${styles.console}`)!;
    await Promise.all(
      graph.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
    expect(graph.scrollWidth).toBeLessThanOrEqual(graph.clientWidth + 1);
    await expect.element(screen.getByRole("button", { name: "Renderer · Running" })).toBeVisible();
    await page.screenshot({ path: `__screenshots__/hive-comb-${width}.png`, element: graph });
  }
  await screen.getByRole("button", { name: /Show more/ }).click();
  await expect.element(screen.getByRole("button", { name: /Installer/ })).toBeVisible();
});
