import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  GaugeIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Label } from "../../components/ui/label";
import { ScrollArea } from "../../components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Skeleton } from "../../components/ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { cn } from "../../lib/utils";
import { GroupDetailSheet } from "./GroupDetailSheet";
import {
  formatCompactNumber,
  formatPaceMultiplier,
  formatRelativeHours,
  formatResetCountdown,
  formatSpendPair,
  poolShortName,
} from "./groupFormatting";
import type { GroupThreadViewItem, GroupViewItem } from "./groupMetricsViewModel";
import { DEFAULT_QUOTA_PROFILE_ID } from "./groupQuotaStore";
import { GroupQuotaDialog } from "./GroupQuotaDialog";
import { FleetDonutRing, MiniRunsSparkbars, PoolRunwayArc } from "./GroupsCharts";
import { GroupsListView } from "./GroupsListView";
import { QuotaPaceView } from "./QuotaPaceView";
import { useGroupActions, type SnoozeDurationChoice } from "./useGroupActions";
import { useGroupMetricsData } from "./useGroupMetricsData";

export interface GroupsRouteSearch {
  readonly tab?: "groups" | "pace" | undefined;
  readonly window?: 1 | 7 | 30 | undefined;
  readonly group?: string | undefined;
  readonly status?: "all" | "flagged" | "running" | "paused" | undefined;
  readonly q?: string | undefined;
  readonly currency?: "idr" | "usd" | undefined;
}

const SKELETON_ROW_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4"] as const;

export function GroupsPage() {
  const gt = useGT();
  const messages = useMessages();
  const search = useSearch({ strict: false }) as GroupsRouteSearch;
  const navigate = useNavigate();

  const tab = search.tab ?? "groups";
  const windowDays: 1 | 7 | 30 = search.window === 1 || search.window === 30 ? search.window : 7;
  const statusFilter = search.status ?? "all";
  const query = search.q ?? "";
  const currencyMode = search.currency ?? "idr";

  const updateSearch = (patch: Partial<GroupsRouteSearch>) => {
    void navigate({
      to: "/groups" as never,
      replace: true,
      search: ((prev: GroupsRouteSearch) => ({
        ...prev,
        ...patch,
      })) as never,
    });
  };

  const {
    viewModel,
    quotaStore,
    isPending,
    hasError,
    errorMessage,
    lastUpdatedAt,
    activeSidebarProfileName,
    usdToIdrRate,
    refresh,
  } = useGroupMetricsData(windowDays);

  const actions = useGroupActions();
  const [editingGroup, setEditingGroup] = useState<GroupViewItem | null>(null);
  const [newProfileOpen, setNewProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");

  const groupsByKey = new Map<string, GroupViewItem>();
  for (const g of viewModel.groups) groupsByKey.set(g.key, g);
  if (viewModel.ungrouped) groupsByKey.set(viewModel.ungrouped.key, viewModel.ungrouped);

  const selectedGroup = search.group ? (groupsByKey.get(search.group) ?? null) : null;

  const q = query.trim().toLowerCase();
  const filteredGroups = viewModel.groups.filter((g) => {
    if (statusFilter === "flagged") {
      if (g.quotaEvaluation?.status !== "over" && g.quotaEvaluation?.status !== "warn") {
        return false;
      }
    } else if (statusFilter === "running") {
      if (g.runningCount === 0 && g.waitingCount === 0) return false;
    } else if (statusFilter === "paused") {
      if (!g.isPaused && g.pausedCount === 0) return false;
    }
    if (!q) return true;
    return (
      g.label.toLowerCase().includes(q) ||
      g.models.some((m) => m.model.toLowerCase().includes(q)) ||
      g.threads.some((t) => t.title.toLowerCase().includes(q))
    );
  });

  const groupShells = (group: GroupViewItem) =>
    group.threads.flatMap((t) => (t.shell ? [t.shell] : []));

  const handlePauseGroup = (group: GroupViewItem) => {
    void actions.pauseThreads(group.key, groupShells(group), group.earliestPoolResetAt);
  };
  const handleSnoozeGroup = (group: GroupViewItem, choice: SnoozeDurationChoice) => {
    void actions.snoozeThreads(group.key, groupShells(group), choice);
  };
  const handleWakeGroup = (group: GroupViewItem) => {
    void actions.wakeThreads(group.key, groupShells(group));
  };
  const handleSettleGroup = (group: GroupViewItem) => {
    void actions.settleThreads(group.key, groupShells(group));
  };
  const handlePauseThread = (thread: GroupThreadViewItem) => {
    if (!thread.shell) return;
    void actions.pauseThreads(thread.key, [thread.shell]);
  };
  const handleSnoozeThread = (thread: GroupThreadViewItem, choice: SnoozeDurationChoice) => {
    if (!thread.shell) return;
    void actions.snoozeThreads(thread.key, [thread.shell], choice);
  };
  const handleWakeThread = (thread: GroupThreadViewItem) => {
    if (!thread.shell) return;
    void actions.wakeThreads(thread.key, [thread.shell]);
  };
  const handleSettleThread = (thread: GroupThreadViewItem) => {
    if (!thread.shell) return;
    void actions.settleThreads(thread.key, [thread.shell]);
  };

  const totalSpend = formatSpendPair(
    viewModel.totals.total.totalEstimatedUsd,
    usdToIdrRate,
    currencyMode,
  );
  const totalSubSpend = formatSpendPair(
    viewModel.totals.total.subscriptionEstimatedUsd,
    usdToIdrRate,
    currencyMode,
  );
  const totalApiSpend = formatSpendPair(
    viewModel.totals.total.apiCostUsd,
    usdToIdrRate,
    currencyMode,
  );
  const tightest = viewModel.tightestPool;
  const tightestTone: "ok" | "warn" | "over" = tightest?.willExhaustBeforeReset
    ? "over"
    : tightest?.paceMultiplier !== null &&
        tightest?.paceMultiplier !== undefined &&
        tightest.paceMultiplier > 1.15
      ? "warn"
      : "ok";

  const updatedLabel =
    lastUpdatedAt > 0
      ? new Date(lastUpdatedAt).toLocaleTimeString(undefined, {
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;

  const flaggedTotal = viewModel.overBudgetCount + viewModel.warnBudgetCount;

  const statusTabs = [
    { id: "all" as const, label: gt`All` },
    {
      id: "flagged" as const,
      label: flaggedTotal ? gt`Flagged (${{ count: flaggedTotal }})` : gt`Flagged`,
    },
    { id: "running" as const, label: gt`Active` },
    { id: "paused" as const, label: gt`Paused` },
  ];

  const handleCreateProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const created = quotaStore.createProfile(newProfileName, true);
    if (created) {
      setNewProfileName("");
      setNewProfileOpen(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <ScrollArea className="h-full min-h-0 flex-1">
        <WorkspacePageContainer width="expanded" className="gap-5 pb-14">
          {/* Command header */}
          <header className="sticky top-0 z-10 -mx-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/85 px-3 py-2.5 backdrop-blur-md">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex items-center gap-2">
                <GaugeIcon className="size-4.5 text-primary" aria-hidden />
                <h1 className="text-base font-semibold tracking-tight text-foreground">
                  <T>Groups</T>
                </h1>
              </div>
              {activeSidebarProfileName ? (
                <Badge size="sm" variant="outline" title={gt`Scoped by active sidebar profile`}>
                  {activeSidebarProfileName}
                </Badge>
              ) : null}
              <div
                role="tablist"
                aria-label={gt`Groups views`}
                className="flex items-center rounded-lg border bg-muted/45 p-0.5 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "groups"}
                  onClick={() => updateSearch({ tab: "groups" })}
                  className={cn(
                    "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors",
                    tab === "groups"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <LayersIcon className="size-3.5" aria-hidden />
                  <T>Groups</T>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "pace"}
                  onClick={() => updateSearch({ tab: "pace" })}
                  className={cn(
                    "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors",
                    tab === "pace"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <ActivityIcon className="size-3.5" aria-hidden />
                  <T>Quota Pace</T>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Switchable Quota Profile */}
              <div className="flex items-center gap-1">
                <Select
                  value={quotaStore.activeProfile.id}
                  onValueChange={(v) => v && quotaStore.selectProfile(v)}
                >
                  <SelectTrigger size="sm" className="h-7 min-w-32" aria-label={gt`Quota profile`}>
                    <SlidersHorizontalIcon className="size-3 text-muted-foreground" aria-hidden />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {quotaStore.state.profiles.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  size="icon-xs"
                  variant="outline"
                  aria-label={gt`New quota profile`}
                  title={gt`Create quota profile`}
                  onClick={() => setNewProfileOpen(true)}
                >
                  <PlusIcon />
                </Button>
                {quotaStore.activeProfile.id !== DEFAULT_QUOTA_PROFILE_ID ? (
                  <Button
                    size="icon-xs"
                    variant="ghost-destructive"
                    aria-label={gt`Delete active quota profile`}
                    title={gt`Delete active quota profile`}
                    onClick={() => quotaStore.deleteProfile(quotaStore.activeProfile.id)}
                  >
                    <Trash2Icon />
                  </Button>
                ) : null}
              </div>

              {/* Window selector */}
              <div className="flex items-center rounded-lg border bg-muted/45 p-0.5 text-xs">
                {([1, 7, 30] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => updateSearch({ window: days })}
                    className={cn(
                      "rounded-md px-2 py-1 font-medium tabular-nums transition-colors",
                      windowDays === days
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <T>
                      <Var>{days}</Var>d
                    </T>
                  </button>
                ))}
              </div>

              {/* Currency toggle */}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={() =>
                        updateSearch({ currency: currencyMode === "idr" ? "usd" : "idr" })
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-md border bg-background px-2 text-xs font-medium text-foreground hover:bg-accent/50"
                      aria-label={gt`Toggle display currency`}
                    />
                  }
                >
                  <WalletIcon className="size-3.5 text-muted-foreground" aria-hidden />
                  {currencyMode.toUpperCase()}
                </TooltipTrigger>
                <TooltipPopup>{gt`Toggle display currency`}</TooltipPopup>
              </Tooltip>

              <Button
                size="xs"
                variant="outline"
                onClick={refresh}
                title={gt`Refresh group metrics`}
              >
                <RefreshCwIcon className={cn(isPending && "animate-spin")} />
                {updatedLabel ? updatedLabel : <T>Refresh</T>}
              </Button>
            </div>
          </header>

          {/* Partial / Error banners */}
          {hasError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-3 text-sm text-destructive-foreground"
            >
              <span className="inline-flex items-center gap-2">
                <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
                {errorMessage ?? <T>Could not load group metrics.</T>}
              </span>
              <Button size="xs" variant="outline" onClick={refresh}>
                <RotateCcwIcon />
                <T>Retry</T>
              </Button>
            </div>
          ) : viewModel.partial ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/10 px-4 py-2 text-xs text-warning-foreground">
              <span className="inline-flex items-center gap-2">
                <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
                <T>
                  Partial data:{" "}
                  <Var>
                    {viewModel.partialReasons[0] ?? gt`Some provider sources are unavailable.`}
                  </Var>
                </T>
              </span>
              <Button size="xs" variant="ghost" onClick={refresh}>
                <RotateCcwIcon />
                <T>Retry</T>
              </Button>
            </div>
          ) : null}

          {/* Asymmetric KPI Decision Band */}
          <section className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-[1.1fr_1fr_1.25fr_0.9fr]">
            {/* Tightest Pool Runway */}
            <div className="flex items-center gap-3.5 rounded-xl border bg-card/90 p-4">
              <PoolRunwayArc
                remainingPercent={tightest?.remainingPercent ?? null}
                reservePercent={quotaStore.activeProfile.reservePercent}
                tone={tightestTone}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>Tightest Pool</T>
                </span>
                <span className="truncate text-sm font-semibold text-foreground">
                  {tightest ? poolShortName(tightest.poolKey, messages) : <T>No pool</T>}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {tightest ? (
                    formatResetCountdown(tightest.resetsAt, undefined, messages)
                  ) : (
                    <T>No reset reported</T>
                  )}
                </span>
                {tightest ? (
                  <Badge
                    size="sm"
                    className="w-fit"
                    variant={
                      tightestTone === "over"
                        ? "error"
                        : tightestTone === "warn"
                          ? "warning"
                          : "success"
                    }
                  >
                    {tightest.willExhaustBeforeReset ? (
                      <T>
                        Empty in{" "}
                        <Var>{formatRelativeHours(tightest.hoursUntilEmpty, messages)}</Var>
                      </T>
                    ) : (
                      <T>
                        Pace <Var>{formatPaceMultiplier(tightest.paceMultiplier)}</Var>
                      </T>
                    )}
                  </Badge>
                ) : null}
              </div>
            </div>

            {/* Active Fleet Composition */}
            <div className="flex items-center gap-3.5 rounded-xl border bg-card/90 p-4">
              <FleetDonutRing
                running={viewModel.fleet.running}
                waiting={viewModel.fleet.waiting}
                paused={viewModel.fleet.paused}
                settled={viewModel.fleet.settled}
                idle={viewModel.fleet.idle}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs tabular-nums">
                <span className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>Live Threads</T>
                </span>
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 pt-0.5">
                  <span className="text-foreground">
                    <span className="me-1.5 inline-block size-1.5 rounded-full bg-info" />
                    <T>
                      <Var>{viewModel.fleet.running}</Var> running
                    </T>
                  </span>
                  <span className="text-foreground">
                    <span className="me-1.5 inline-block size-1.5 rounded-full bg-warning" />
                    <T>
                      <Var>{viewModel.fleet.waiting}</Var> waiting
                    </T>
                  </span>
                  <span className="text-muted-foreground">
                    <span className="me-1.5 inline-block size-1.5 rounded-full bg-muted-foreground" />
                    <T>
                      <Var>{viewModel.fleet.paused}</Var> paused
                    </T>
                  </span>
                  <span className="text-muted-foreground">
                    <span className="me-1.5 inline-block size-1.5 rounded-full bg-success" />
                    <T>
                      <Var>{viewModel.fleet.settled}</Var> settled
                    </T>
                  </span>
                </div>
              </div>
            </div>

            {/* Period Spend Anchor */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/[0.06] p-4">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>
                    Spend (<Var>{windowDays}</Var>d)
                  </T>
                </span>
                <span className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
                  {totalSpend.primary}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  <T>
                    Sub <Var>{totalSubSpend.primary}</Var> · API <Var>{totalApiSpend.primary}</Var>
                  </T>
                </span>
                <span className="text-2xs text-muted-foreground tabular-nums">
                  <T>
                    <Var>
                      {formatCompactNumber(
                        viewModel.totals.total.tokens.input +
                          viewModel.totals.total.tokens.cached +
                          viewModel.totals.total.tokens.output +
                          viewModel.totals.total.tokens.reasoning,
                      )}
                    </Var>{" "}
                    tokens · <Var>{viewModel.totalWindowRuns}</Var> runs
                  </T>
                </span>
              </div>
              <MiniRunsSparkbars runs={viewModel.dailyRuns7d} barColorClass="bg-primary" />
            </div>

            {/* Attention / Budget Strip */}
            <div className="flex flex-col justify-between gap-2 rounded-xl border bg-card/90 p-4">
              <span className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                <T>Budget Alerts</T>
              </span>
              {flaggedTotal > 0 ? (
                <>
                  <div className="flex items-baseline gap-2 tabular-nums">
                    <span className="text-2xl font-semibold text-destructive-foreground">
                      {viewModel.overBudgetCount}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <T>
                        over · <Var>{viewModel.warnBudgetCount}</Var> warn
                      </T>
                    </span>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    className="w-fit"
                    onClick={() => updateSearch({ tab: "groups", status: "flagged" })}
                  >
                    <AlertTriangleIcon />
                    <T>Show flagged</T>
                  </Button>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <CheckCircle2Icon className="size-4 text-success-foreground" aria-hidden />
                    <T>All within cap</T>
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    <T>
                      Reserve floor <Var>{quotaStore.activeProfile.reservePercent}</Var>%
                    </T>
                  </span>
                </>
              )}
            </div>
          </section>

          {/* Loading skeleton */}
          {isPending && viewModel.groups.length === 0 && !viewModel.ungrouped ? (
            <div className="flex flex-col gap-2.5">
              {SKELETON_ROW_KEYS.map((id) => (
                <Skeleton key={id} className="h-18 w-full" />
              ))}
            </div>
          ) : tab === "pace" ? (
            <QuotaPaceView
              pools={viewModel.pools}
              attribution={viewModel.attribution}
              groupsByKey={groupsByKey}
              currencyMode={currencyMode}
              usdToIdrRate={usdToIdrRate}
              busyKey={actions.busyKey}
              onInspectGroup={(g) => updateSearch({ group: g.key })}
              onPauseGroup={handlePauseGroup}
            />
          ) : (
            <div className="flex flex-col gap-3.5">
              {/* Search & filter bar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <InputGroup className="w-64">
                    <InputGroupAddon align="inline-start">
                      <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    </InputGroupAddon>
                    <InputGroupInput
                      size="compact"
                      value={query}
                      onChange={(e) => updateSearch({ q: e.target.value || undefined })}
                      placeholder={gt`Search groups, models, threads…`}
                    />
                  </InputGroup>
                  <div className="flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs">
                    {statusTabs.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => updateSearch({ status: item.id })}
                        className={cn(
                          "rounded-md px-2.5 py-1 font-medium transition-colors",
                          statusFilter === item.id
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">
                  <T>
                    <Var>{filteredGroups.length}</Var> of <Var>{viewModel.groups.length}</Var>{" "}
                    groups
                  </T>
                </span>
              </div>

              {viewModel.groups.length === 0 &&
              (!viewModel.ungrouped || viewModel.ungrouped.threadCount === 0) ? (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-10 text-center">
                  <LayersIcon className="size-8 text-muted-foreground/60" aria-hidden />
                  <p className="text-sm font-medium text-foreground">
                    <T>No thread groups yet</T>
                  </p>
                  <p className="max-w-sm text-xs text-muted-foreground">
                    <T>
                      Group threads in the sidebar to track per-group quota caps, spend, models, and
                      pause or snooze controls together.
                    </T>
                  </p>
                </div>
              ) : filteredGroups.length === 0 && statusFilter !== "all" ? (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center">
                  <p className="text-sm font-medium text-foreground">
                    <T>No matching groups</T>
                  </p>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => updateSearch({ status: "all", q: undefined })}
                  >
                    <RotateCcwIcon />
                    <T>Clear filters</T>
                  </Button>
                </div>
              ) : (
                <GroupsListView
                  groups={filteredGroups}
                  ungrouped={statusFilter === "all" && !query ? viewModel.ungrouped : null}
                  currencyMode={currencyMode}
                  usdToIdrRate={usdToIdrRate}
                  busyKey={actions.busyKey}
                  onInspect={(g) => updateSearch({ group: g.key })}
                  onEditQuota={(g) => setEditingGroup(g)}
                  onPause={handlePauseGroup}
                  onSnooze={handleSnoozeGroup}
                  onWake={handleWakeGroup}
                />
              )}
            </div>
          )}

          {/* Detail Drawer */}
          <GroupDetailSheet
            group={selectedGroup}
            currencyMode={currencyMode}
            usdToIdrRate={usdToIdrRate}
            busyKey={actions.busyKey}
            onClose={() => updateSearch({ group: undefined })}
            onEditQuota={(g) => setEditingGroup(g)}
            onPauseGroup={handlePauseGroup}
            onSnoozeGroup={handleSnoozeGroup}
            onWakeGroup={handleWakeGroup}
            onSettleGroup={handleSettleGroup}
            onPauseThread={handlePauseThread}
            onSnoozeThread={handleSnoozeThread}
            onWakeThread={handleWakeThread}
            onSettleThread={handleSettleThread}
          />

          {/* Set Quota Dialog */}
          <GroupQuotaDialog
            group={editingGroup}
            pools={viewModel.pools}
            profileName={quotaStore.activeProfile.name}
            onClose={() => setEditingGroup(null)}
            onSave={(groupId, rule) => quotaStore.setRule(groupId, rule)}
          />

          {/* New Quota Profile Dialog */}
          <Dialog open={newProfileOpen} onOpenChange={setNewProfileOpen}>
            <DialogPopup className="max-w-sm">
              <form onSubmit={handleCreateProfile}>
                <DialogHeader>
                  <DialogTitle>
                    <span className="flex items-center gap-2 text-base">
                      <PlusIcon className="size-4 text-muted-foreground" aria-hidden />
                      <T>New Quota Profile</T>
                    </span>
                  </DialogTitle>
                  <DialogDescription>
                    <T>
                      Clones the current group caps and reserve floor so you can switch allocations
                      in one click.
                    </T>
                  </DialogDescription>
                </DialogHeader>
                <DialogPanel>
                  <div className="flex flex-col gap-1.5 py-1">
                    <Label htmlFor="new-quota-profile-name">
                      <T>Profile name</T>
                    </Label>
                    <Input
                      id="new-quota-profile-name"
                      value={newProfileName}
                      onChange={(e) => setNewProfileName(e.target.value)}
                      placeholder={gt`Sprint, Saver, Weekend…`}
                      maxLength={40}
                      autoFocus
                    />
                  </div>
                </DialogPanel>
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setNewProfileOpen(false)}
                  >
                    <XIcon />
                    <T>Cancel</T>
                  </Button>
                  <Button type="submit" size="sm" disabled={!newProfileName.trim()}>
                    <PlusIcon />
                    <T>Create profile</T>
                  </Button>
                </DialogFooter>
              </form>
            </DialogPopup>
          </Dialog>
        </WorkspacePageContainer>
      </ScrollArea>
    </div>
  );
}
