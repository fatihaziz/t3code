import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type GroupMetricsReport,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useEffect, useState } from "react";

import "~/index.css";
import { render } from "../../../test/render";
import { Badge } from "~/components/ui/badge";
import { buildGroupsViewModel } from "./groupMetricsViewModel";
import {
  DEFAULT_GROUP_QUOTA_STATE,
  upsertGroupQuotaRule,
  type GroupQuotaRule,
} from "./groupQuotaStore";
import { GroupDetailSheet } from "./GroupDetailSheet";
import { GroupQuotaDialog } from "./GroupQuotaDialog";
import { FleetDonutRing, MiniRunsSparkbars, PoolRunwayArc } from "./GroupsCharts";
import { GroupsListView } from "./GroupsListView";
import { QuotaPaceView } from "./QuotaPaceView";
import {
  formatCompactNumber,
  formatPaceMultiplier,
  formatRelativeHours,
  formatResetCountdown,
  formatSpendPair,
  poolShortName,
} from "./groupFormatting";

const NOW_MS = Date.parse("2026-12-23T12:00:00.000Z");
const ENV_ID = EnvironmentId.make("env-local");

function makeShell(
  id: string,
  projectId: string,
  title: string,
  opts: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    providerInstanceId: ProviderInstanceId.make("antigravity-main"),
    modelSelection: { provider: "antigravity", model: "claude-sonnet-4" } as never,
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make(id),
    },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 3,
    visibleItemCount: 3,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-23T11:30:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    source: {} as EnvironmentThreadShell["source"],
    ...opts,
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectId),
    title,
  };
}

function makeFixtureReport(): GroupMetricsReport {
  return {
    generatedAt: "2026-12-23T12:00:00.000Z",
    windowDays: 7,
    timeZone: "UTC",
    partial: false,
    partialReasons: [],
    pools: [
      {
        scopeTargetKey: "provider:antigravity-main",
        driver: "antigravity",
        instanceIds: ["antigravity-main"],
        poolKey: "3p",
        label: "Claude/GPT Weekly",
        usedPercent: 78,
        remainingPercent: 22,
        resetsAt: "2026-12-24T18:00:00.000Z",
        windowDurationMins: 10080,
        monthlyUsd: 20,
        hourlyBurn6h: [
          { bucketStart: "2026-12-23T06:00:00.000Z", percentBurned: 0.9, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T07:00:00.000Z", percentBurned: 1.2, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T08:00:00.000Z", percentBurned: 1.6, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T09:00:00.000Z", percentBurned: 1.4, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T10:00:00.000Z", percentBurned: 2.1, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T11:00:00.000Z", percentBurned: 1.8, apiCostUsd: 0 },
        ],
        budgetPerHour: 0.73,
        paceMultiplier: 2.05,
        hoursUntilEmpty: 14.6,
        hoursUntilReset: 30,
      },
      {
        scopeTargetKey: "provider:antigravity-main",
        driver: "antigravity",
        instanceIds: ["antigravity-main"],
        poolKey: "gemini",
        label: "Gemini Weekly",
        usedPercent: 34,
        remainingPercent: 66,
        resetsAt: "2026-12-27T12:00:00.000Z",
        windowDurationMins: 10080,
        monthlyUsd: 20,
        hourlyBurn6h: [
          { bucketStart: "2026-12-23T06:00:00.000Z", percentBurned: 0.3, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T07:00:00.000Z", percentBurned: 0.5, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T08:00:00.000Z", percentBurned: 0.4, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T09:00:00.000Z", percentBurned: 0.7, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T10:00:00.000Z", percentBurned: 0.6, apiCostUsd: 0 },
          { bucketStart: "2026-12-23T11:00:00.000Z", percentBurned: 0.5, apiCostUsd: 0 },
        ],
        budgetPerHour: 0.68,
        paceMultiplier: 0.74,
        hoursUntilEmpty: 132,
        hoursUntilReset: 96,
      },
    ],
    groups: [
      {
        groupId: "grp-web",
        label: "Frontend Rewrite",
        threadCount: 3,
        totalAgentTimeMs: 118 * 60_000,
        todayAgentTimeMs: 44 * 60_000,
        windowAgentTimeMs: 118 * 60_000,
        completedRunsByDay: [
          { day: "2026-12-17", count: 2 },
          { day: "2026-12-18", count: 4 },
          { day: "2026-12-19", count: 1 },
          { day: "2026-12-20", count: 6 },
          { day: "2026-12-21", count: 3 },
          { day: "2026-12-22", count: 8 },
          { day: "2026-12-23", count: 5 },
        ],
        tokens: { input: 640_000, cached: 210_000, output: 98_000, reasoning: 14_000 },
        apiCostUsd: 2.35,
        subscriptionShares: [
          {
            scopeTargetKey: "provider:antigravity-main",
            driver: "antigravity",
            poolKey: "3p",
            label: "Claude/GPT Weekly",
            percentOfPool: 28,
            estimatedUsd: 1.4,
          },
        ],
        models: [
          {
            provider: "antigravity",
            instanceId: "antigravity-main",
            model: "claude-sonnet-4",
            poolKey: "3p",
            inputTokens: 420_000,
            cachedTokens: 160_000,
            outputTokens: 64_000,
            reasoningTokens: 10_000,
            costUsd: 0,
            runs: 18,
            agentTimeMs: 80 * 60_000,
          },
          {
            provider: "9router",
            instanceId: "ninerouter-main",
            model: "deepseek-v4.1-flash",
            poolKey: "default",
            inputTokens: 220_000,
            cachedTokens: 50_000,
            outputTokens: 34_000,
            reasoningTokens: 4_000,
            costUsd: 2.35,
            runs: 11,
            agentTimeMs: 38 * 60_000,
          },
        ],
        hourlyBurn6h: [],
        threads: [
          {
            threadId: "t-web-1",
            projectId: "proj-web",
            title: "Build Groups dashboard charts",
            status: "running",
            snoozedUntil: null,
            totalAgentTimeMs: 62 * 60_000,
            todayAgentTimeMs: 32 * 60_000,
            windowAgentTimeMs: 62 * 60_000,
            completedRunsByDay: [{ day: "2026-12-23", count: 4 }],
            tokens: { input: 360_000, cached: 120_000, output: 54_000, reasoning: 8_000 },
            apiCostUsd: 1.15,
            subscriptionShares: [
              {
                scopeTargetKey: "provider:antigravity-main",
                driver: "antigravity",
                poolKey: "3p",
                label: "Claude/GPT Weekly",
                percentOfPool: 18,
                estimatedUsd: 0.9,
              },
            ],
            models: [
              {
                provider: "antigravity",
                instanceId: "antigravity-main",
                model: "claude-sonnet-4",
                poolKey: "3p",
                inputTokens: 360_000,
                cachedTokens: 120_000,
                outputTokens: 54_000,
                reasoningTokens: 8_000,
                costUsd: 0,
                runs: 10,
                agentTimeMs: 62 * 60_000,
              },
            ],
          },
          {
            threadId: "t-web-2",
            projectId: "proj-web",
            title: "Fix sidebar badge tooltip",
            status: "waiting",
            snoozedUntil: null,
            totalAgentTimeMs: 34 * 60_000,
            todayAgentTimeMs: 12 * 60_000,
            windowAgentTimeMs: 34 * 60_000,
            completedRunsByDay: [{ day: "2026-12-22", count: 5 }],
            tokens: { input: 180_000, cached: 60_000, output: 30_000, reasoning: 4_000 },
            apiCostUsd: 0.75,
            subscriptionShares: [],
            models: [],
          },
          {
            threadId: "t-web-3",
            projectId: "proj-web",
            title: "Token format unit checks",
            status: "settled",
            snoozedUntil: null,
            totalAgentTimeMs: 22 * 60_000,
            todayAgentTimeMs: 0,
            windowAgentTimeMs: 22 * 60_000,
            completedRunsByDay: [{ day: "2026-12-21", count: 3 }],
            tokens: { input: 100_000, cached: 30_000, output: 14_000, reasoning: 2_000 },
            apiCostUsd: 0.45,
            subscriptionShares: [],
            models: [],
          },
        ],
      },
      {
        groupId: "grp-api",
        label: "Server Telemetry",
        threadCount: 2,
        totalAgentTimeMs: 64 * 60_000,
        todayAgentTimeMs: 20 * 60_000,
        windowAgentTimeMs: 64 * 60_000,
        completedRunsByDay: [
          { day: "2026-12-17", count: 1 },
          { day: "2026-12-18", count: 2 },
          { day: "2026-12-19", count: 3 },
          { day: "2026-12-20", count: 2 },
          { day: "2026-12-21", count: 5 },
          { day: "2026-12-22", count: 4 },
          { day: "2026-12-23", count: 3 },
        ],
        tokens: { input: 310_000, cached: 90_000, output: 42_000, reasoning: 6_000 },
        apiCostUsd: 0,
        subscriptionShares: [
          {
            scopeTargetKey: "provider:antigravity-main",
            driver: "antigravity",
            poolKey: "gemini",
            label: "Gemini Weekly",
            percentOfPool: 16,
            estimatedUsd: 0.8,
          },
        ],
        models: [
          {
            provider: "antigravity",
            instanceId: "antigravity-main",
            model: "gemini-2.5-pro",
            poolKey: "gemini",
            inputTokens: 310_000,
            cachedTokens: 90_000,
            outputTokens: 42_000,
            reasoningTokens: 6_000,
            costUsd: 0,
            runs: 20,
            agentTimeMs: 64 * 60_000,
          },
        ],
        hourlyBurn6h: [],
        threads: [
          {
            threadId: "t-api-1",
            projectId: "proj-api",
            title: "Verify dual pool split",
            status: "idle",
            snoozedUntil: null,
            totalAgentTimeMs: 64 * 60_000,
            todayAgentTimeMs: 20 * 60_000,
            windowAgentTimeMs: 64 * 60_000,
            completedRunsByDay: [{ day: "2026-12-23", count: 3 }],
            tokens: { input: 310_000, cached: 90_000, output: 42_000, reasoning: 6_000 },
            apiCostUsd: 0,
            subscriptionShares: [],
            models: [],
          },
        ],
      },
      {
        groupId: "grp-docs",
        label: "Release Notes",
        threadCount: 1,
        totalAgentTimeMs: 14 * 60_000,
        todayAgentTimeMs: 0,
        windowAgentTimeMs: 14 * 60_000,
        completedRunsByDay: [{ day: "2026-12-22", count: 2 }],
        tokens: { input: 45_000, cached: 12_000, output: 8_000, reasoning: 0 },
        apiCostUsd: 0,
        subscriptionShares: [],
        models: [],
        hourlyBurn6h: [],
        threads: [
          {
            threadId: "t-doc-1",
            projectId: "proj-docs",
            title: "Refresh T3-MODS.md",
            status: "paused",
            snoozedUntil: "2026-12-25T12:00:00.000Z",
            totalAgentTimeMs: 14 * 60_000,
            todayAgentTimeMs: 0,
            windowAgentTimeMs: 14 * 60_000,
            completedRunsByDay: [{ day: "2026-12-22", count: 2 }],
            tokens: { input: 45_000, cached: 12_000, output: 8_000, reasoning: 0 },
            apiCostUsd: 0,
            subscriptionShares: [],
            models: [],
          },
        ],
      },
      {
        groupId: null,
        label: "Ungrouped",
        threadCount: 1,
        totalAgentTimeMs: 8 * 60_000,
        todayAgentTimeMs: 8 * 60_000,
        windowAgentTimeMs: 8 * 60_000,
        completedRunsByDay: [{ day: "2026-12-23", count: 1 }],
        tokens: { input: 18_000, cached: 4_000, output: 3_000, reasoning: 0 },
        apiCostUsd: 0.12,
        subscriptionShares: [],
        models: [],
        hourlyBurn6h: [],
        threads: [
          {
            threadId: "t-loose-1",
            projectId: "proj-web",
            title: "Quick build check",
            status: "idle",
            snoozedUntil: null,
            totalAgentTimeMs: 8 * 60_000,
            todayAgentTimeMs: 8 * 60_000,
            windowAgentTimeMs: 8 * 60_000,
            completedRunsByDay: [{ day: "2026-12-23", count: 1 }],
            tokens: { input: 18_000, cached: 4_000, output: 3_000, reasoning: 0 },
            apiCostUsd: 0.12,
            subscriptionShares: [],
            models: [],
          },
        ],
      },
    ],
  };
}

function GroupsFixtureHarness({ theme }: { readonly theme: "dark" | "light" }) {
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    return () => {
      document.documentElement.classList.remove("dark");
    };
  }, [theme]);

  const [tab, setTab] = useState<"groups" | "pace">("groups");
  const [store, setStore] = useState(() => {
    let s = upsertGroupQuotaRule(DEFAULT_GROUP_QUOTA_STATE, "grp-web", {
      kind: "weekly_percent",
      limit: 25,
      warnPercent: 80,
      poolKey: "3p",
      priority: "high",
    });
    s = upsertGroupQuotaRule(s, "grp-api", {
      kind: "weekly_percent",
      limit: 20,
      warnPercent: 80,
      poolKey: "gemini",
      priority: "normal",
    });
    return s;
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);

  const vm = buildGroupsViewModel({
    reports: [{ environmentId: ENV_ID, report: makeFixtureReport() }],
    shells: [
      makeShell("t-web-1", "proj-web", "Build Groups dashboard charts", {
        runtime: { status: "running", activeRunId: "r-1" } as never,
        group: { id: "grp-web", name: "Frontend Rewrite" } as never,
      }),
      makeShell("t-web-2", "proj-web", "Fix sidebar badge tooltip", {
        hasPendingUserInput: true,
        group: { id: "grp-web", name: "Frontend Rewrite" } as never,
      }),
      makeShell("t-web-3", "proj-web", "Token format unit checks", {
        settledAt: "2026-12-22T10:00:00.000Z",
        group: { id: "grp-web", name: "Frontend Rewrite" } as never,
      }),
      makeShell("t-api-1", "proj-api", "Verify dual pool split", {
        group: { id: "grp-api", name: "Server Telemetry" } as never,
      }),
      makeShell("t-doc-1", "proj-docs", "Refresh T3-MODS.md", {
        snoozedUntil: "2026-12-25T12:00:00.000Z",
        group: { id: "grp-docs", name: "Release Notes" } as never,
      }),
      makeShell("t-loose-1", "proj-web", "Quick build check"),
    ],
    allowedProjectKeys: null,
    profile: store.profiles[0]!,
    usdToIdrRate: 16_000,
    subscriptionPriceOverrides: {},
    nowMs: NOW_MS,
  });

  const byKey = new Map(vm.groups.map((g) => [g.key, g]));
  if (vm.ungrouped) byKey.set(vm.ungrouped.key, vm.ungrouped);
  const tightest = vm.tightestPool;
  const totalSpend = formatSpendPair(vm.totals.total.totalEstimatedUsd, 16_000, "idr");
  const subSpend = formatSpendPair(vm.totals.total.subscriptionEstimatedUsd, 16_000, "idr");
  const apiSpend = formatSpendPair(vm.totals.total.apiCostUsd, 16_000, "idr");

  return (
    <div className="bg-background text-foreground" style={{ minHeight: "100vh", padding: 24 }}>
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h1 className="text-base font-semibold">Groups</h1>
            <div className="flex items-center rounded-lg border bg-muted/45 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab("groups")}
                className={
                  tab === "groups"
                    ? "rounded-md bg-background px-2.5 py-1 font-medium text-foreground shadow-xs"
                    : "rounded-md px-2.5 py-1 text-muted-foreground"
                }
              >
                Groups
              </button>
              <button
                type="button"
                onClick={() => setTab("pace")}
                className={
                  tab === "pace"
                    ? "rounded-md bg-background px-2.5 py-1 font-medium text-foreground shadow-xs"
                    : "rounded-md px-2.5 py-1 text-muted-foreground"
                }
              >
                Quota Pace
              </button>
            </div>
          </div>
          <span className="text-xs text-muted-foreground">Profile: Default · 7d · IDR</span>
        </div>

        <section className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-[1.1fr_1fr_1.25fr_0.9fr]">
          <div className="flex items-center gap-3.5 rounded-xl border bg-card p-4">
            <PoolRunwayArc
              remainingPercent={tightest?.remainingPercent ?? null}
              reservePercent={10}
              tone="over"
            />
            <div className="flex flex-col gap-1">
              <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                Tightest Pool
              </span>
              <span className="text-sm font-semibold">
                {tightest ? poolShortName(tightest.poolKey) : "—"}
              </span>
              <span className="text-xs text-muted-foreground">
                {formatResetCountdown(tightest?.resetsAt ?? null, NOW_MS)}
              </span>
              <Badge size="sm" variant="error" className="w-fit">
                Empty in {formatRelativeHours(tightest?.hoursUntilEmpty ?? null)}
              </Badge>
            </div>
          </div>
          <div className="flex items-center gap-3.5 rounded-xl border bg-card p-4">
            <FleetDonutRing
              running={vm.fleet.running}
              waiting={vm.fleet.waiting}
              paused={vm.fleet.paused}
              settled={vm.fleet.settled}
              idle={vm.fleet.idle}
            />
            <div className="flex flex-col gap-1 text-xs">
              <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                Live Threads
              </span>
              <span>
                {vm.fleet.running} running · {vm.fleet.waiting} waiting
              </span>
              <span className="text-muted-foreground">
                {vm.fleet.paused} paused · {vm.fleet.settled} settled
              </span>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/[0.06] p-4">
            <div className="flex flex-col gap-1">
              <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                Spend (7d)
              </span>
              <span className="text-xl font-semibold tabular-nums">{totalSpend.primary}</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                Sub {subSpend.primary} · API {apiSpend.primary}
              </span>
              <span className="text-2xs text-muted-foreground tabular-nums">
                {formatCompactNumber(vm.totals.total.tokens.input + vm.totals.total.tokens.output)}{" "}
                tokens · {vm.totalWindowRuns} runs
              </span>
            </div>
            <MiniRunsSparkbars runs={vm.dailyRuns7d} barColorClass="bg-primary" />
          </div>
          <div className="flex flex-col justify-between gap-2 rounded-xl border bg-card p-4">
            <span className="text-2xs uppercase tracking-wider text-muted-foreground">
              Budget Alerts
            </span>
            <div className="text-2xl font-semibold text-destructive-foreground tabular-nums">
              {vm.overBudgetCount}{" "}
              <span className="text-xs font-normal text-muted-foreground">
                over · {vm.warnBudgetCount} warn
              </span>
            </div>
            <span className="text-xs text-muted-foreground">
              Pace {formatPaceMultiplier(tightest?.paceMultiplier ?? null)}
            </span>
          </div>
        </section>

        {tab === "groups" ? (
          <GroupsListView
            groups={vm.groups}
            ungrouped={vm.ungrouped}
            currencyMode="idr"
            usdToIdrRate={16_000}
            busyKey={null}
            onInspect={(g) => setSelectedKey(g.key)}
            onEditQuota={(g) => setEditingKey(g.key)}
            onPause={vi.fn()}
            onSnooze={vi.fn()}
            onWake={vi.fn()}
          />
        ) : (
          <QuotaPaceView
            pools={vm.pools}
            attribution={vm.attribution}
            groupsByKey={byKey}
            currencyMode="idr"
            usdToIdrRate={16_000}
            busyKey={null}
            onInspectGroup={(g) => setSelectedKey(g.key)}
            onPauseGroup={vi.fn()}
          />
        )}

        <GroupDetailSheet
          group={selectedKey ? (byKey.get(selectedKey) ?? null) : null}
          currencyMode="idr"
          usdToIdrRate={16_000}
          busyKey={null}
          onClose={() => setSelectedKey(null)}
          onEditQuota={(g) => setEditingKey(g.key)}
          onPauseGroup={vi.fn()}
          onSnoozeGroup={vi.fn()}
          onWakeGroup={vi.fn()}
          onSettleGroup={vi.fn()}
          onPauseThread={vi.fn()}
          onSnoozeThread={vi.fn()}
          onWakeThread={vi.fn()}
          onSettleThread={vi.fn()}
        />

        <GroupQuotaDialog
          group={editingKey ? (byKey.get(editingKey) ?? null) : null}
          pools={vm.pools}
          profileName="Default"
          onClose={() => setEditingKey(null)}
          onSave={(groupId, rule: GroupQuotaRule | null) =>
            setStore((prev) => upsertGroupQuotaRule(prev, groupId, rule))
          }
        />
      </div>
    </div>
  );
}

describe("Groups dashboard browser proof", () => {
  it("renders Groups view, switches to Quota Pace, opens detail drawer, and captures dark desktop PNGs", async () => {
    await page.viewport(1280, 800);
    const rendered = await render(<GroupsFixtureHarness theme="dark" />);

    await expect.element(page.getByText("Frontend Rewrite")).toBeVisible();
    await expect.element(page.getByText("Server Telemetry")).toBeVisible();
    await expect.element(page.getByText("Release Notes")).toBeVisible();
    await expect.element(page.getByText("112%")).toBeVisible();
    await page.screenshot({ path: "../../tmp/groups-proof/groups-dark-1280.png" });

    await userEvent.click(page.getByRole("button", { name: "Quota Pace" }));
    await expect.element(page.getByText("Claude/GPT Weekly")).toBeVisible();
    await expect.element(page.getByText("Gemini Weekly")).toBeVisible();
    await page.screenshot({ path: "../../tmp/groups-proof/pace-dark-1280.png" });

    await userEvent.click(page.getByRole("button", { name: "Groups" }));
    await userEvent.click(page.getByText("Frontend Rewrite"));
    await expect.element(page.getByText("Build Groups dashboard charts")).toBeVisible();
    await page.screenshot({ path: "../../tmp/groups-proof/detail-dark-1280.png" });
    rendered.unmount();
  });

  it("renders cleanly in light mode at 1280x800 and dark mode at 920x720", async () => {
    await page.viewport(1280, 800);
    const lightRendered = await render(<GroupsFixtureHarness theme="light" />);
    await expect.element(page.getByText("Frontend Rewrite")).toBeVisible();
    await page.screenshot({ path: "../../tmp/groups-proof/groups-light-1280.png" });
    lightRendered.unmount();

    await page.viewport(920, 720);
    const narrowRendered = await render(<GroupsFixtureHarness theme="dark" />);
    await expect.element(page.getByText("Frontend Rewrite")).toBeVisible();
    await page.screenshot({ path: "../../tmp/groups-proof/groups-dark-920.png" });
    narrowRendered.unmount();
  });
});
