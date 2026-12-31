import { EnvironmentId, ProjectId, ThreadGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadGroupPauseMode, ThreadGroupPolicy } from "@t3tools/contracts/settings";
import type { GroupSpendEntry, ThreadSpend } from "@t3tools/contracts/usage";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { canonicalThreadGroupForest } from "@t3tools/client-runtime/state/thread-groups";
import { computeCatchResetBudget } from "@t3tools/shared/limitCatchReset";
import type { LimitForecast } from "@t3tools/shared/limitForecast";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { SnoozePreset } from "~/components/Sidebar.snooze";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import type { CatchResetPoolSummary } from "./CatchResetHud";
import {
  UsageGroupsSectionView,
  type EnvironmentGroupSnapshot,
  type EnvironmentSpendState,
  type GroupRowModel,
} from "./UsageGroupsSection";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("project-1");
const NOW_MS = Date.parse("2026-12-30T09:00:00.000Z");
const NOW_ISO = new Date(NOW_MS).toISOString();
const RESET_MS = Date.parse("2027-01-05T17:37:00.000Z");
const RESET_ISO = new Date(RESET_MS).toISOString();
const WAKE_LATER_ISO = new Date(NOW_MS + 3 * 3_600_000).toISOString();

const TEST_SNOOZE_PRESETS: readonly SnoozePreset[] = [
  {
    id: "later-today",
    label: "Later today",
    whenLabel: "6:00 PM",
    snoozedUntil: WAKE_LATER_ISO,
  },
  {
    id: "tomorrow",
    label: "Tomorrow",
    whenLabel: "Thu 9:00 AM",
    snoozedUntil: new Date(NOW_MS + 24 * 3_600_000).toISOString(),
  },
];

function makePeriod(percent: number, partial = false): ThreadSpend["today"] {
  if (percent <= 0) return { partial, shares: [] };
  return {
    partial,
    shares: [
      {
        provider: "antigravity",
        monthlyUsd: 20,
        window: "weekly",
        percent,
      },
    ],
  };
}

function makeThread(input: {
  readonly id: string;
  readonly group: ThreadGroup;
  readonly isRunning?: boolean;
  readonly hasPendingApprovals?: boolean;
  readonly snoozedUntil?: string | null;
}): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: ThreadId.make(input.id),
    projectId: PROJECT_ID,
    title: input.id,
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity-default"),
      model: "gemini-helium",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    archivedAt: null,
    deletedAt: null,
    group: input.group,
    pinned: false,
    settledOverride: null,
    snoozedUntil: input.snoozedUntil ?? null,
    isRunning: input.isRunning ?? false,
    hasPendingApprovals: input.hasPendingApprovals ?? false,
    hasPendingUserInput: false,
    hasRunningSubagents: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    latestTurnStatus: null,
    latestTurnCompletedAt: null,
    latestUserMessageAt: null,
  } as unknown as EnvironmentThreadShell;
}

function makeBinding(): CatchResetPoolSummary {
  const budget = computeCatchResetBudget({
    remainingPct: 65,
    nowMs: NOW_MS,
    resetsAtMs: RESET_MS,
    windowDurationMs: 7 * 24 * 3_600_000,
    velocityPctPerHr5m: 5.1,
    velocityPctPerHr1h: 5.1,
    activeWeekdays: [1, 2, 3, 4, 5],
    reservePct: 5,
    timeZone: "Asia/Jakarta",
    sampleCount: 12,
  });
  const forecast: LimitForecast = {
    capacity: 100,
    current: 65,
    burnPerHour: 1.6,
    history: [],
    measuredFrom: NOW_MS,
    projected: [],
    historyRate: [],
    projectedRate: [],
    emptyAt: NOW_MS + 40 * 3_600_000,
    nextReset: { at: RESET_MS, restores: 100 },
    accounts: new Map(),
  };
  return {
    pool: {
      driver: ProviderDriverKind.make("antigravity"),
      accounts: [],
      windows: [],
    } as unknown as CatchResetPoolSummary["pool"],
    label: "Antigravity",
    window: {
      id: "weekly",
      kind: "weekly",
      label: "Weekly",
      members: [],
    } as unknown as CatchResetPoolSummary["window"],
    forecast,
    budget,
    burnPerHourPct: 5.1,
    resetsAtMs: RESET_MS,
  };
}

const GROUP_EMERGENCY: ThreadGroup = {
  id: ThreadGroupId.make("g-emergency"),
  name: "Fatih Emergency Money",
};
const GROUP_HARNESS: ThreadGroup = { id: ThreadGroupId.make("g-harness"), name: "HARNESS IMPROVE" };
const GROUP_PUSARAN: ThreadGroup = { id: ThreadGroupId.make("g-pusaran"), name: "PUSARAN" };
const GROUP_ORCH: ThreadGroup = { id: ThreadGroupId.make("g-orch"), name: "MAIN ORCHESTRATOR" };
const GROUP_TRADING: ThreadGroup = { id: ThreadGroupId.make("g-trading"), name: "TRADING" };

const INITIAL_THREADS: readonly EnvironmentThreadShell[] = [
  makeThread({ id: "t-1", group: GROUP_EMERGENCY, isRunning: true, hasPendingApprovals: true }),
  makeThread({ id: "t-2", group: GROUP_EMERGENCY }),
  makeThread({ id: "t-3", group: GROUP_HARNESS, isRunning: true }),
  makeThread({ id: "t-4", group: GROUP_PUSARAN }),
  makeThread({ id: "t-5", group: GROUP_ORCH }),
  makeThread({ id: "t-6", group: GROUP_TRADING, snoozedUntil: WAKE_LATER_ISO }),
];

const INITIAL_SPEND: readonly GroupSpendEntry[] = [
  {
    groupId: GROUP_EMERGENCY.id,
    spend: {
      today: makePeriod(42, true),
      threeDays: makePeriod(60, true),
      sevenDays: makePeriod(83.6, true),
      total: makePeriod(120, true),
    },
  },
  {
    groupId: GROUP_HARNESS.id,
    spend: {
      today: makePeriod(18, true),
      threeDays: makePeriod(20, true),
      sevenDays: makePeriod(6.6, true),
      total: makePeriod(30, true),
    },
  },
  {
    groupId: GROUP_PUSARAN.id,
    spend: {
      today: makePeriod(0),
      threeDays: makePeriod(10, true),
      sevenDays: makePeriod(5.6, true),
      total: makePeriod(20, true),
    },
  },
  {
    groupId: GROUP_ORCH.id,
    spend: {
      today: makePeriod(0),
      threeDays: makePeriod(5, true),
      sevenDays: makePeriod(2.1, true),
      total: makePeriod(15, true),
    },
  },
  {
    groupId: GROUP_TRADING.id,
    spend: {
      today: makePeriod(0),
      threeDays: makePeriod(5, true),
      sevenDays: makePeriod(2.1, true),
      total: makePeriod(15, true),
    },
  },
];

function buildSnapshot(
  threads: readonly EnvironmentThreadShell[],
  policies: Readonly<Record<string, ThreadGroupPolicy | undefined>>,
): EnvironmentGroupSnapshot {
  const forest = canonicalThreadGroupForest(threads);
  const groups = [...forest.values()].map((canonical) => {
    const members = threads.filter((thread) => thread.group?.id === canonical.id);
    return {
      canonical,
      members,
      threadIds: members.map((thread) => thread.id),
    };
  });
  return {
    environmentId: ENV_ID,
    label: "Local",
    canWriteSettings: true,
    policies,
    catchResetSettings: undefined,
    threads,
    groups,
  };
}

function Harness({
  initialPolicies = {},
  spendState = {
    entries: INITIAL_SPEND,
    allowed: true,
    isPending: false,
    error: null,
  },
  empty = false,
  onPolicyApplySpy,
  onSnoozeSpy,
  onWakeSpy,
  onOpenPolicySpy,
  onRetrySpy,
}: {
  readonly initialPolicies?: Readonly<Record<string, ThreadGroupPolicy | undefined>>;
  readonly spendState?: EnvironmentSpendState;
  readonly empty?: boolean;
  readonly onPolicyApplySpy?: (payload: {
    readonly groupId: string;
    readonly pausedMode: ThreadGroupPauseMode | null;
    readonly pausedUntil: string | null;
  }) => void;
  readonly onSnoozeSpy?: (groupId: string, snoozedUntil: string) => void;
  readonly onWakeSpy?: (groupId: string) => void;
  readonly onOpenPolicySpy?: (groupId: string) => void;
  readonly onRetrySpy?: () => void;
}) {
  const [policies, setPolicies] =
    useState<Readonly<Record<string, ThreadGroupPolicy | undefined>>>(initialPolicies);
  const [threads, setThreads] = useState<readonly EnvironmentThreadShell[]>(INITIAL_THREADS);

  const envSnapshots = [buildSnapshot(empty ? [] : threads, policies)];
  const spendByEnv: Record<string, EnvironmentSpendState> = { [ENV_ID]: spendState };

  return (
    <div className="@container/usage-page min-h-screen bg-background text-foreground">
      <WorkspacePageContainer width="expanded" className="p-6">
        <UsageGroupsSectionView
          envSnapshots={envSnapshots}
          spendByEnv={spendByEnv}
          binding={makeBinding()}
          now={NOW_MS}
          timestampFormat="12-hour"
          rate={16_000}
          overrides={{}}
          busyKeys={new Set()}
          onRetryAllSpend={() => onRetrySpy?.()}
          onApplyPausePolicy={(_envId, groupId, _groupName, existing, pausedMode, pausedUntil) => {
            onPolicyApplySpy?.({ groupId, pausedMode, pausedUntil });
            setPolicies((prev) => ({
              ...prev,
              [groupId]: {
                mode: existing?.mode ?? "inherit",
                modelRules: existing?.modelRules ?? {},
                effortCeiling: existing?.effortCeiling ?? null,
                autoRoutingDefault: existing?.autoRoutingDefault ?? false,
                defaultModelSelection: existing?.defaultModelSelection ?? null,
                pausedMode,
                pausedUntil,
              },
            }));
          }}
          onSnoozeGroup={(row: GroupRowModel, preset: SnoozePreset) => {
            onSnoozeSpy?.(row.canonical.id, preset.snoozedUntil);
            setThreads((prev) =>
              prev.map((thread) =>
                thread.group?.id === row.canonical.id
                  ? { ...thread, snoozedUntil: preset.snoozedUntil }
                  : thread,
              ),
            );
          }}
          onWakeGroup={(row: GroupRowModel) => {
            onWakeSpy?.(row.canonical.id);
            setThreads((prev) =>
              prev.map((thread) =>
                thread.group?.id === row.canonical.id ? { ...thread, snoozedUntil: null } : thread,
              ),
            );
          }}
          onOpenPolicy={(target) => onOpenPolicySpy?.(target.group.id)}
          resolveSnoozeMenuPresets={() => TEST_SNOOZE_PRESETS}
          pickSnoozeMenuPreset={(shown, id) => shown.find((preset) => preset.id === id)}
        />
      </WorkspacePageContainer>
    </div>
  );
}

describe("UsageGroupsSectionView", () => {
  it("reconciles burn shares to 100%, switches 24h/3d/7d/All, and filters/searches groups", async () => {
    await page.viewport(1280, 800);
    document.documentElement.classList.add("dark");
    await using screen = await render(<Harness />);

    await expect.element(screen.getByText("Fatih Emergency Money").first()).toBeVisible();
    await expect.element(screen.getByText("5 of 5 groups")).toBeVisible();

    // 7d default shares: 83.6, 6.6, 5.6, 2.1, 2.1 => Hamilton-reconciled to 84, 7, 5, 2, 2 = 100% (never 101%).
    const shareCells = [...document.querySelectorAll('[data-slot="group-burn-share"]')].map((el) =>
      Number.parseInt(el.textContent?.trim() ?? "0", 10),
    );
    expect(shareCells.reduce((sum, n) => sum + n, 0)).toBe(100);
    await expect
      .element(screen.getByText(/Includes unpriced or partial provider quota windows/))
      .toBeVisible();

    // Switch window to 24h: only Fatih Emergency Money (70%) + HARNESS IMPROVE (30%) burned.
    await userEvent.click(screen.getByRole("button", { name: "24h" }));
    const dayShares = [...document.querySelectorAll('[data-slot="group-burn-share"]')].map((el) =>
      Number.parseInt(el.textContent?.trim() ?? "0", 10),
    );
    expect(dayShares.reduce((sum, n) => sum + n, 0)).toBe(100);
    expect(dayShares.slice(0, 2)).toEqual([70, 30]);

    // Filter to Snoozed shows only TRADING.
    await userEvent.click(screen.getByRole("button", { name: "Snoozed" }));
    await expect.element(screen.getByText("1 of 5 groups")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Wake" })).toBeVisible();

    // Search with zero matches reveals Clear filters button.
    await userEvent.fill(screen.getByRole("searchbox", { name: "Search groups" }), "nonexistent");
    await expect.element(screen.getByText("No groups match your filters")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await expect.element(screen.getByText("5 of 5 groups")).toBeVisible();
  });

  it("handles Pause (block until reset), Resume, Soft throttle (Low), Snooze/Wake isolation, and Policy trigger", async () => {
    await page.viewport(1280, 800);
    const onPolicyApplySpy = vi.fn();
    const onSnoozeSpy = vi.fn();
    const onWakeSpy = vi.fn();
    const onOpenPolicySpy = vi.fn();

    await using screen = await render(
      <Harness
        onPolicyApplySpy={onPolicyApplySpy}
        onSnoozeSpy={onSnoozeSpy}
        onWakeSpy={onWakeSpy}
        onOpenPolicySpy={onOpenPolicySpy}
      />,
    );

    // Pause Fatih Emergency Money -> Until next reset.
    await userEvent.click(screen.getByRole("button", { name: "Pause Fatih Emergency Money" }));
    const untilResetItems = screen.getByRole("menuitem", { name: /Until next reset/ });
    await userEvent.click(untilResetItems.first());

    expect(onPolicyApplySpy).toHaveBeenCalledWith({
      groupId: GROUP_EMERGENCY.id,
      pausedMode: "block",
      pausedUntil: RESET_ISO,
    });
    await expect.element(screen.getByRole("button", { name: "Resume" })).toBeVisible();

    // Resume clears pausedMode and pausedUntil.
    await userEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(onPolicyApplySpy).toHaveBeenLastCalledWith({
      groupId: GROUP_EMERGENCY.id,
      pausedMode: null,
      pausedUntil: null,
    });

    // Soft throttle (Low effort) -> Until resumed (second "Until resumed" menu item).
    await userEvent.click(screen.getByRole("button", { name: "Pause HARNESS IMPROVE" }));
    const untilResumedItems = screen.getByRole("menuitem", { name: "Until resumed" });
    await userEvent.click(untilResumedItems.nth(1));
    expect(onPolicyApplySpy).toHaveBeenLastCalledWith({
      groupId: GROUP_HARNESS.id,
      pausedMode: "throttle",
      pausedUntil: null,
    });

    // Snooze PUSARAN does NOT call policy update (strictly separated from Pause).
    const policyCallCountBeforeSnooze = onPolicyApplySpy.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Snooze PUSARAN" }));
    await expect
      .element(screen.getByText("Hide from Active sidebar (does not block runs)"))
      .toBeVisible();
    await userEvent.click(screen.getByRole("menuitem", { name: /Later today/ }));
    expect(onSnoozeSpy).toHaveBeenCalledWith(GROUP_PUSARAN.id, WAKE_LATER_ISO);
    expect(onPolicyApplySpy).toHaveBeenCalledTimes(policyCallCountBeforeSnooze);

    // Wake TRADING.
    await userEvent.click(screen.getByRole("button", { name: "Wake" }).first());
    expect(onWakeSpy).toHaveBeenCalled();

    // Policy button opens policy callback.
    await userEvent.click(screen.getByRole("button", { name: "Policy for Fatih Emergency Money" }));
    expect(onOpenPolicySpy).toHaveBeenCalledWith(GROUP_EMERGENCY.id);
  });

  it("renders deliberate empty, loading, permission-denied, and error+Retry states", async () => {
    await page.viewport(1280, 800);
    const onRetrySpy = vi.fn();

    // Empty state
    await using screen = await render(<Harness empty onRetrySpy={onRetrySpy} />);
    await expect.element(screen.getByText("No thread groups yet")).toBeVisible();

    // Loading skeleton
    await screen.rerender(
      <Harness
        spendState={{ entries: [], allowed: true, isPending: true, error: null }}
        onRetrySpy={onRetrySpy}
      />,
    );
    expect(document.querySelector('[data-slot="usage-groups-loading"]')).not.toBeNull();

    // Permission denied
    await screen.rerender(
      <Harness
        spendState={{ entries: [], allowed: false, isPending: false, error: null }}
        onRetrySpy={onRetrySpy}
      />,
    );
    await expect
      .element(screen.getByText("Spend attribution requires diagnostics read permission."))
      .toBeVisible();

    // Error + Retry
    await screen.rerender(
      <Harness
        spendState={{ entries: [], allowed: true, isPending: false, error: "Network failed" }}
        onRetrySpy={onRetrySpy}
      />,
    );
    await expect.element(screen.getByText("Could not load group spend")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetrySpy).toHaveBeenCalledTimes(1);
  });
});
