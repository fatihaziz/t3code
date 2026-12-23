import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { msg, Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArrowUpDownIcon,
  CheckCircle2Icon,
  Columns3Icon,
  CpuIcon,
  FolderKanbanIcon,
  LayersIcon,
  ListTreeIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
  Table2Icon,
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
import { buildThreadRouteParams } from "../../threadRoutes";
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
import { formatCacheHit, KanbanBoardView } from "./KanbanBoardView";
import { ProjectAuditView } from "./ProjectAuditView";
import { ProjectDetailSheet } from "./ProjectDetailSheet";
import { ProjectModelPolicyDialog, type ModelPolicyDialogTarget } from "./ProjectModelPolicyDialog";
import {
  buildKanbanBoardModel,
  type KanbanProjectCard,
  type KanbanSortKey,
  type KanbanThreadCard,
} from "./projectWasteModel";
import { QuotaPaceView } from "./QuotaPaceView";
import { useGroupActions, type SnoozeDurationChoice } from "./useGroupActions";
import { useGroupMetricsData } from "./useGroupMetricsData";

export type GroupsTabId = "board" | "projects" | "groups" | "pace";

export interface GroupsRouteSearch {
  readonly tab?: GroupsTabId | undefined;
  readonly cardMode?: "projects" | "threads" | undefined;
  readonly sort?: KanbanSortKey | undefined;
  readonly flagged?: "1" | undefined;
  readonly model?: string | undefined;
  readonly project?: string | undefined;
  readonly window?: 1 | 7 | 30 | undefined;
  readonly group?: string | undefined;
  readonly status?: "all" | "flagged" | "running" | "paused" | undefined;
  readonly q?: string | undefined;
  readonly currency?: "idr" | "usd" | undefined;
}

const SKELETON_CARD_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4"] as const;

const SORT_OPTIONS: ReadonlyArray<{ readonly value: KanbanSortKey; readonly label: string }> = [
  { value: "waste", label: msg("Token waste") },
  { value: "wrong_model", label: msg("Wrong model") },
  { value: "tokens", label: msg("Total tokens") },
  { value: "spend", label: msg("Spend") },
  { value: "tokens_per_run", label: msg("Avg tok / run") },
  { value: "name", label: msg("Name") },
];

export function GroupsPage() {
  const gt = useGT();
  const messages = useMessages();
  const search = useSearch({ strict: false }) as GroupsRouteSearch;
  const navigate = useNavigate();
  const router = useRouter();

  const tab: GroupsTabId = search.tab ?? "board";
  const cardMode = search.cardMode ?? "projects";
  const sortBy: KanbanSortKey = search.sort ?? "waste";
  const onlyFlagged = search.flagged === "1";
  const modelFilter = search.model ?? null;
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
    projects,
    quotaStore,
    policyStore,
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
  const [policyTarget, setPolicyTarget] = useState<ModelPolicyDialogTarget | null>(null);
  const [newProfileOpen, setNewProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");

  const groupsByKey = new Map<string, GroupViewItem>();
  for (const g of viewModel.groups) groupsByKey.set(g.key, g);
  if (viewModel.ungrouped) groupsByKey.set(viewModel.ungrouped.key, viewModel.ungrouped);

  const selectedGroup = search.group ? (groupsByKey.get(search.group) ?? null) : null;

  const boardModel = buildKanbanBoardModel({
    viewModel,
    projects,
    policyState: policyStore.state,
    sortBy,
    query,
    onlyFlagged,
    modelFilter,
  });

  // Unfiltered alert counts so KPI card always shows the full picture even when filtered.
  const summaryBoardModel =
    query || onlyFlagged || modelFilter
      ? buildKanbanBoardModel({
          viewModel,
          projects,
          policyState: policyStore.state,
          sortBy,
        })
      : boardModel;

  const detectedModelSet = new Set<string>();
  for (const group of viewModel.groups) {
    for (const m of group.models) detectedModelSet.add(m.model);
    for (const thread of group.threads) {
      for (const m of thread.models) detectedModelSet.add(m.model);
    }
  }
  if (viewModel.ungrouped) {
    for (const m of viewModel.ungrouped.models) detectedModelSet.add(m.model);
    for (const thread of viewModel.ungrouped.threads) {
      for (const m of thread.models) detectedModelSet.add(m.model);
    }
  }
  const detectedModels = [...detectedModelSet].sort((a, b) => a.localeCompare(b));

  const selectedProject = search.project
    ? (boardModel.projects.find((p) => p.key === search.project) ??
      summaryBoardModel.projects.find((p) => p.key === search.project) ??
      null)
    : null;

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
  const projectShells = (project: KanbanProjectCard) =>
    project.threads.flatMap((t) => (t.shell ? [t.shell] : []));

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
  const handlePauseThread = (thread: GroupThreadViewItem | KanbanThreadCard) => {
    if (!thread.shell) return;
    void actions.pauseThreads(thread.key, [thread.shell]);
  };
  const handleSnoozeThread = (
    thread: GroupThreadViewItem | KanbanThreadCard,
    choice: SnoozeDurationChoice,
  ) => {
    if (!thread.shell) return;
    void actions.snoozeThreads(thread.key, [thread.shell], choice);
  };
  const handleWakeThread = (thread: GroupThreadViewItem | KanbanThreadCard) => {
    if (!thread.shell) return;
    void actions.wakeThreads(thread.key, [thread.shell]);
  };
  const handleSettleThread = (thread: GroupThreadViewItem | KanbanThreadCard) => {
    if (!thread.shell) return;
    void actions.settleThreads(thread.key, [thread.shell]);
  };

  const handlePauseProject = (project: KanbanProjectCard) => {
    void actions.pauseThreads(
      `project:${project.key}`,
      projectShells(project),
      project.earliestPoolResetAt,
    );
  };
  const handleSnoozeProject = (project: KanbanProjectCard, choice: SnoozeDurationChoice) => {
    void actions.snoozeThreads(`project:${project.key}`, projectShells(project), choice);
  };
  const handleWakeProject = (project: KanbanProjectCard) => {
    void actions.wakeThreads(`project:${project.key}`, projectShells(project));
  };
  const handleSettleProject = (project: KanbanProjectCard) => {
    void actions.settleThreads(`project:${project.key}`, projectShells(project));
  };

  const handleOpenThread = (thread: KanbanThreadCard) => {
    if (!thread.environmentId) return;
    updateSearch({ project: undefined });
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({
        environmentId: thread.environmentId as never,
        threadId: thread.threadId as never,
      }),
    });
  };

  const handleToggleModelFilter = (modelName: string) => {
    if (modelFilter?.toLowerCase() === modelName.toLowerCase()) {
      updateSearch({ model: undefined });
    } else {
      updateSearch({ model: modelName });
    }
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
  const hasBoardFilters = Boolean(query.trim() || onlyFlagged || modelFilter);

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

  const navTabs: ReadonlyArray<{
    readonly id: GroupsTabId;
    readonly label: string;
    readonly icon: typeof Columns3Icon;
  }> = [
    { id: "board", label: msg("Board"), icon: Columns3Icon },
    { id: "projects", label: msg("Projects"), icon: Table2Icon },
    { id: "groups", label: msg("Groups"), icon: LayersIcon },
    { id: "pace", label: msg("Quota Pace"), icon: ActivityIcon },
  ];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <ScrollArea className="h-full min-h-0 flex-1">
        <WorkspacePageContainer width="expanded" className="gap-3 pb-12">
          {/* Command header */}
          <header className="sticky top-0 z-10 -mx-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/85 px-3 py-2 backdrop-blur-md">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <Columns3Icon className="size-4 text-primary" aria-hidden />
                <h1 className="whitespace-nowrap text-sm font-semibold tracking-tight text-foreground">
                  <T>Kanban Board</T>
                </h1>
              </div>
              {activeSidebarProfileName ? (
                <Tooltip>
                  <TooltipTrigger render={<Badge size="sm" variant="outline" />}>
                    {activeSidebarProfileName}
                  </TooltipTrigger>
                  <TooltipPopup>{gt`Scoped by active sidebar profile`}</TooltipPopup>
                </Tooltip>
              ) : null}
              <div
                role="tablist"
                aria-label={gt`Dashboard views`}
                className="flex items-center rounded-lg border bg-muted/45 p-0.5 text-xs"
              >
                {navTabs.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => updateSearch({ tab: item.id })}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors",
                        active
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" aria-hidden />
                      {messages(item.label)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => setPolicyTarget({ kind: "global" })}
              >
                <ShieldAlertIcon />
                <T>Model Policy</T>
              </Button>

              {tab === "groups" || tab === "pace" ? (
                <div className="flex items-center gap-1">
                  <Select
                    value={quotaStore.activeProfile.id}
                    onValueChange={(v) => v && quotaStore.selectProfile(v)}
                  >
                    <SelectTrigger
                      size="sm"
                      className="h-7 min-w-28"
                      aria-label={gt`Quota profile`}
                    >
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
                    onClick={() => setNewProfileOpen(true)}
                  >
                    <PlusIcon />
                  </Button>
                  {quotaStore.activeProfile.id !== DEFAULT_QUOTA_PROFILE_ID ? (
                    <Button
                      size="icon-xs"
                      variant="ghost-destructive"
                      aria-label={gt`Delete active quota profile`}
                      onClick={() => quotaStore.deleteProfile(quotaStore.activeProfile.id)}
                    >
                      <Trash2Icon />
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {/* Window selector */}
              <div
                role="group"
                aria-label={gt`Time window`}
                className="flex items-center rounded-lg border bg-muted/45 p-0.5 text-xs"
              >
                {([1, 7, 30] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    aria-pressed={windowDays === days}
                    onClick={() => updateSearch({ window: days })}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-0.5 font-medium tabular-nums transition-colors",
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
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border bg-background px-2 text-xs font-medium text-foreground hover:bg-accent/50"
                      aria-label={gt`Toggle display currency`}
                    />
                  }
                >
                  <WalletIcon className="size-3.5 text-muted-foreground" aria-hidden />
                  {currencyMode.toUpperCase()}
                </TooltipTrigger>
                <TooltipPopup>{gt`Toggle display currency`}</TooltipPopup>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={gt`Refresh metrics`}
                      onClick={refresh}
                    />
                  }
                >
                  <RefreshCwIcon className={cn(isPending && "animate-spin")} />
                  {updatedLabel ? updatedLabel : <T>Refresh</T>}
                </TooltipTrigger>
                <TooltipPopup>{gt`Refresh metrics`}</TooltipPopup>
              </Tooltip>
            </div>
          </header>

          {/* Partial / Error banners */}
          {hasError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-2 text-xs text-destructive-foreground"
            >
              <span className="inline-flex items-center gap-2">
                <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
                {errorMessage ?? <T>Could not load metrics.</T>}
              </span>
              <Button size="xs" variant="outline" onClick={refresh}>
                <RotateCcwIcon />
                <T>Retry</T>
              </Button>
            </div>
          ) : viewModel.partial ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/10 px-4 py-1.5 text-xs text-warning-foreground">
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

          {/* Compact 4-card KPI strip so Kanban cards sit above the fold at 1280x800 */}
          <section className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-[1.2fr_1.2fr_1.05fr_0.95fr]">
            {/* 1. Waste & Wrong-Model Alerts */}
            <div
              className={cn(
                "flex items-center justify-between gap-2.5 rounded-xl border bg-card/90 px-3.5 py-2.5",
                summaryBoardModel.wrongModelProjectCount > 0 &&
                  "border-destructive/40 bg-destructive/[0.04]",
                summaryBoardModel.wrongModelProjectCount === 0 &&
                  summaryBoardModel.wasteFlaggedProjectCount > 0 &&
                  "border-warning/35 bg-warning/[0.03]",
              )}
            >
              <div className="flex min-w-0 flex-col gap-0.5 tabular-nums">
                <span className="text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>Waste & Wrong-Model Alerts</T>
                </span>
                {summaryBoardModel.wasteFlaggedProjectCount > 0 ? (
                  <>
                    <div className="flex items-baseline gap-2">
                      <span
                        className={cn(
                          "text-lg font-semibold leading-tight",
                          summaryBoardModel.wrongModelProjectCount > 0
                            ? "text-destructive-foreground"
                            : "text-warning-foreground",
                        )}
                      >
                        {summaryBoardModel.wrongModelProjectCount}
                      </span>
                      <span className="truncate text-2xs text-muted-foreground">
                        <T>
                          wrong model ·{" "}
                          <Plural
                            n={summaryBoardModel.wrongModelThreadCount}
                            one={
                              <>
                                <Var>{summaryBoardModel.wrongModelThreadCount}</Var> thread
                              </>
                            }
                          >
                            <Var>{summaryBoardModel.wrongModelThreadCount}</Var> threads
                          </Plural>
                        </T>
                      </span>
                    </div>
                    <span className="text-2xs text-muted-foreground">
                      <T>
                        <Var>{summaryBoardModel.wasteFlaggedProjectCount}</Var> flagged · Cache{" "}
                        <Var>{formatCacheHit(summaryBoardModel.overallCacheHitPercent)}</Var>
                      </T>
                    </span>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                      <CheckCircle2Icon className="size-4 text-success-foreground" aria-hidden />
                      <T>All models compliant</T>
                    </div>
                    <span className="text-2xs text-muted-foreground">
                      <T>
                        Cache hit{" "}
                        <Var>{formatCacheHit(summaryBoardModel.overallCacheHitPercent)}</Var>
                      </T>
                    </span>
                  </>
                )}
              </div>
              <Button
                size="xs"
                variant={onlyFlagged ? "default" : "outline"}
                onClick={() => updateSearch({ flagged: onlyFlagged ? undefined : "1" })}
              >
                <AlertTriangleIcon />
                <T>Flagged only</T>
              </Button>
            </div>

            {/* 2. Period Spend */}
            <div className="flex items-center justify-between gap-2.5 rounded-xl border border-primary/25 bg-primary/[0.06] px-3.5 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5 tabular-nums">
                <span className="text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>
                    Period Spend (<Var>{windowDays}</Var>d)
                  </T>
                </span>
                <span className="text-lg font-semibold leading-tight tracking-tight text-foreground">
                  {totalSpend.primary}
                </span>
                <span className="truncate text-2xs text-muted-foreground">
                  <T>
                    Sub <Var>{totalSubSpend.primary}</Var> · API <Var>{totalApiSpend.primary}</Var>
                  </T>
                </span>
                <span className="truncate text-3xs text-muted-foreground">
                  <T>
                    <Var>
                      {formatCompactNumber(
                        viewModel.totals.total.tokens.input +
                          viewModel.totals.total.tokens.cached +
                          viewModel.totals.total.tokens.output +
                          viewModel.totals.total.tokens.reasoning,
                      )}
                    </Var>{" "}
                    tok · <Var>{formatCompactNumber(summaryBoardModel.totalUncachedTokens)}</Var>{" "}
                    uncached
                  </T>
                </span>
              </div>
              <MiniRunsSparkbars runs={viewModel.dailyRuns7d} barColorClass="bg-primary" />
            </div>

            {/* 3. Tightest Pool Runway */}
            <div className="flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2">
              <PoolRunwayArc
                remainingPercent={tightest?.remainingPercent ?? null}
                reservePercent={quotaStore.activeProfile.reservePercent}
                tone={tightestTone}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>Tightest Pool</T>
                </span>
                <span className="truncate text-xs font-semibold text-foreground">
                  {tightest ? poolShortName(tightest.poolKey, messages) : <T>No pool</T>}
                </span>
                <span className="truncate text-2xs text-muted-foreground tabular-nums">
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

            {/* 4. Active Fleet */}
            <div className="flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2">
              <FleetDonutRing
                running={viewModel.fleet.running}
                waiting={viewModel.fleet.waiting}
                paused={viewModel.fleet.paused}
                settled={viewModel.fleet.settled}
                idle={viewModel.fleet.idle}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-2xs tabular-nums">
                <span className="text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>Active Fleet</T>
                </span>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">
                  <span className="text-foreground">
                    <span className="me-1 inline-block size-1.5 rounded-full bg-info" />
                    <T>
                      <Var>{viewModel.fleet.running}</Var> run
                    </T>
                  </span>
                  <span className="text-foreground">
                    <span className="me-1 inline-block size-1.5 rounded-full bg-warning" />
                    <T>
                      <Var>{viewModel.fleet.waiting}</Var> wait
                    </T>
                  </span>
                  <span className="text-muted-foreground">
                    <span className="me-1 inline-block size-1.5 rounded-full bg-muted-foreground" />
                    <T>
                      <Var>{viewModel.fleet.paused}</Var> pause
                    </T>
                  </span>
                  <span className="text-muted-foreground">
                    <span className="me-1 inline-block size-1.5 rounded-full bg-success" />
                    <T>
                      <Var>{viewModel.fleet.settled}</Var> done
                    </T>
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Loading skeleton */}
          {isPending &&
          viewModel.groups.length === 0 &&
          !viewModel.ungrouped &&
          ((tab !== "board" && tab !== "projects") || projects.length === 0) ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
              {SKELETON_CARD_KEYS.map((id) => (
                <Skeleton key={id} className="h-56 w-full" />
              ))}
            </div>
          ) : tab === "board" || tab === "projects" ? (
            <div className="flex flex-col gap-2.5">
              {/* Board / Audit toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <InputGroup className="w-56">
                    <InputGroupAddon align="inline-start">
                      <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    </InputGroupAddon>
                    <InputGroupInput
                      size="compact"
                      aria-label={gt`Search projects, threads, models`}
                      value={query}
                      onChange={(e) => updateSearch({ q: e.target.value || undefined })}
                      placeholder={gt`Search projects, threads, models…`}
                    />
                  </InputGroup>

                  {tab === "board" ? (
                    <div
                      role="group"
                      aria-label={gt`Card mode`}
                      className="flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs"
                    >
                      <button
                        type="button"
                        aria-pressed={cardMode === "projects"}
                        onClick={() => updateSearch({ cardMode: "projects" })}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors",
                          cardMode === "projects"
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <FolderKanbanIcon className="size-3.5" aria-hidden />
                        <T>Projects</T>
                      </button>
                      <button
                        type="button"
                        aria-pressed={cardMode === "threads"}
                        onClick={() => updateSearch({ cardMode: "threads" })}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors",
                          cardMode === "threads"
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <ListTreeIcon className="size-3.5" aria-hidden />
                        <T>Threads</T>
                      </button>
                    </div>
                  ) : null}

                  <Select
                    value={sortBy}
                    onValueChange={(v) => v && updateSearch({ sort: v as KanbanSortKey })}
                  >
                    <SelectTrigger
                      size="sm"
                      className="h-7 w-auto min-w-36"
                      aria-label={gt`Sort cards`}
                    >
                      <ArrowUpDownIcon className="size-3 text-muted-foreground" aria-hidden />
                      <SelectValue>
                        {(val: KanbanSortKey | null) => {
                          const match = SORT_OPTIONS.find((opt) => opt.value === val);
                          return match ? messages(match.label) : messages(SORT_OPTIONS[0]!.label);
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {SORT_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {messages(opt.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>

                  <Select
                    value={modelFilter ?? "__all__"}
                    onValueChange={(v) =>
                      updateSearch({ model: !v || v === "__all__" ? undefined : v })
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      className="h-7 w-auto min-w-32 max-w-48"
                      aria-label={gt`Filter by model`}
                    >
                      <CpuIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                      <SelectValue>
                        {(val: string | null) =>
                          !val || val === "__all__" ? (
                            gt`All models`
                          ) : (
                            <span className="truncate font-mono">{val}</span>
                          )
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="__all__">{gt`All models`}</SelectItem>
                      {modelFilter && !detectedModels.includes(modelFilter) ? (
                        <SelectItem value={modelFilter}>
                          <span className="font-mono">{modelFilter}</span>
                        </SelectItem>
                      ) : null}
                      {detectedModels.map((model) => (
                        <SelectItem key={model} value={model}>
                          <span className="font-mono">{model}</span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>

                  <Button
                    size="xs"
                    variant={onlyFlagged ? "default" : "outline"}
                    aria-pressed={onlyFlagged}
                    onClick={() => updateSearch({ flagged: onlyFlagged ? undefined : "1" })}
                  >
                    <AlertTriangleIcon />
                    <T>Flagged</T>
                  </Button>

                  {modelFilter ? (
                    <Badge size="sm" variant="info">
                      <span className="font-mono">{modelFilter}</span>
                      <button
                        type="button"
                        aria-label={gt`Clear model filter`}
                        onClick={() => updateSearch({ model: undefined })}
                        className="cursor-pointer rounded hover:opacity-75"
                      >
                        <XIcon className="size-3" aria-hidden />
                      </button>
                    </Badge>
                  ) : null}
                </div>

                <span className="text-xs text-muted-foreground tabular-nums">
                  {tab === "board" && cardMode === "threads" ? (
                    <T>
                      <Plural
                        n={boardModel.threads.length}
                        one={
                          <>
                            <Var>{boardModel.threads.length}</Var> thread
                          </>
                        }
                      >
                        <Var>{boardModel.threads.length}</Var> threads
                      </Plural>
                    </T>
                  ) : (
                    <T>
                      <Plural
                        n={boardModel.projects.length}
                        one={
                          <>
                            <Var>{boardModel.projects.length}</Var> project
                          </>
                        }
                      >
                        <Var>{boardModel.projects.length}</Var> projects
                      </Plural>
                    </T>
                  )}
                </span>
              </div>

              {tab === "board" ? (
                <KanbanBoardView
                  boardModel={boardModel}
                  cardMode={cardMode}
                  currencyMode={currencyMode}
                  usdToIdrRate={usdToIdrRate}
                  minCacheHitPercent={policyStore.state.minCacheHitPercent}
                  modelFilter={modelFilter}
                  hasActiveFilters={hasBoardFilters}
                  busyKey={actions.busyKey}
                  onClearFilters={() =>
                    updateSearch({ q: undefined, flagged: undefined, model: undefined })
                  }
                  onToggleModelFilter={handleToggleModelFilter}
                  onInspectProject={(p) => updateSearch({ project: p.key })}
                  onEditPolicy={(p) => setPolicyTarget({ kind: "project", project: p })}
                  onPauseProject={handlePauseProject}
                  onSnoozeProject={handleSnoozeProject}
                  onWakeProject={handleWakeProject}
                  onSettleProject={handleSettleProject}
                  onOpenThread={handleOpenThread}
                  onPauseThread={handlePauseThread}
                  onSnoozeThread={handleSnoozeThread}
                  onWakeThread={handleWakeThread}
                  onSettleThread={handleSettleThread}
                />
              ) : (
                <ProjectAuditView
                  projects={boardModel.projects}
                  sortBy={sortBy}
                  currencyMode={currencyMode}
                  usdToIdrRate={usdToIdrRate}
                  minCacheHitPercent={policyStore.state.minCacheHitPercent}
                  modelFilter={modelFilter}
                  hasActiveFilters={hasBoardFilters}
                  busyKey={actions.busyKey}
                  onChangeSort={(nextSort) => updateSearch({ sort: nextSort })}
                  onClearFilters={() =>
                    updateSearch({ q: undefined, flagged: undefined, model: undefined })
                  }
                  onToggleModelFilter={handleToggleModelFilter}
                  onInspectProject={(p) => updateSearch({ project: p.key })}
                  onEditPolicy={(p) => setPolicyTarget({ kind: "project", project: p })}
                  onPauseProject={handlePauseProject}
                  onWakeProject={handleWakeProject}
                />
              )}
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
            <div className="flex flex-col gap-3">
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
                          "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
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

          {/* Project Detail Drawer */}
          <ProjectDetailSheet
            project={selectedProject}
            currencyMode={currencyMode}
            usdToIdrRate={usdToIdrRate}
            minCacheHitPercent={policyStore.state.minCacheHitPercent}
            modelFilter={modelFilter}
            busyKey={actions.busyKey}
            onClose={() => updateSearch({ project: undefined })}
            onEditPolicy={(p) => setPolicyTarget({ kind: "project", project: p })}
            onPauseProject={handlePauseProject}
            onSnoozeProject={handleSnoozeProject}
            onWakeProject={handleWakeProject}
            onSettleProject={handleSettleProject}
            onOpenThread={handleOpenThread}
            onPauseThread={handlePauseThread}
            onSnoozeThread={handleSnoozeThread}
            onWakeThread={handleWakeThread}
            onSettleThread={handleSettleThread}
            onToggleModelFilter={handleToggleModelFilter}
          />

          {/* Group Detail Drawer */}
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

          {/* Model Policy Dialog */}
          <ProjectModelPolicyDialog
            target={policyTarget}
            policyState={policyStore.state}
            detectedModels={detectedModels}
            onClose={() => setPolicyTarget(null)}
            onSaveProjectPolicy={policyStore.setProjectPolicy}
            onSaveGlobal={policyStore.updateGlobal}
            onResetDefaults={policyStore.resetDefaults}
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
