import { msg, Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ClockIcon,
  PauseCircleIcon,
  PlayIcon,
  SearchIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import {
  formatAgentDuration,
  formatCompactNumber,
  formatResetCountdown,
  formatSpendPair,
} from "./groupFormatting";
import {
  formatCacheHit,
  KANBAN_LANE_META,
  ModelComplianceChip,
  projectColorSwatchClass,
  WasteFlagBadge,
} from "./KanbanBoardView";
import type { KanbanProjectCard, KanbanThreadCard } from "./projectWasteModel";
import { buildSnoozePresets, type SnoozeDurationChoice } from "./useGroupActions";

type ThreadStatusFilter = "all" | KanbanThreadCard["status"];

const STATUS_BADGE_META: Record<
  KanbanThreadCard["status"],
  {
    readonly label: string;
    readonly variant: "info" | "warning" | "secondary" | "success" | "outline";
  }
> = {
  running: { label: msg("Running"), variant: "info" },
  waiting: { label: msg("Waiting"), variant: "warning" },
  paused: { label: msg("Paused"), variant: "secondary" },
  settled: { label: msg("Settled"), variant: "success" },
  idle: { label: msg("Idle"), variant: "outline" },
};

const STATUS_FILTERS: ReadonlyArray<{ readonly id: ThreadStatusFilter; readonly label: string }> = [
  { id: "all", label: msg("All") },
  { id: "running", label: msg("Running") },
  { id: "waiting", label: msg("Waiting") },
  { id: "paused", label: msg("Paused") },
  { id: "settled", label: msg("Settled") },
];

export function ProjectDetailSheet({
  project,
  currencyMode,
  usdToIdrRate,
  minCacheHitPercent,
  modelFilter,
  busyKey,
  onClose,
  onEditPolicy,
  onPauseProject,
  onSnoozeProject,
  onWakeProject,
  onSettleProject,
  onOpenThread,
  onPauseThread,
  onSnoozeThread,
  onWakeThread,
  onSettleThread,
  onToggleModelFilter,
}: {
  readonly project: KanbanProjectCard | null;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly minCacheHitPercent: number;
  readonly modelFilter: string | null;
  readonly busyKey: string | null;
  readonly onClose: () => void;
  readonly onEditPolicy: (project: KanbanProjectCard) => void;
  readonly onPauseProject: (project: KanbanProjectCard) => void;
  readonly onSnoozeProject: (project: KanbanProjectCard, choice: SnoozeDurationChoice) => void;
  readonly onWakeProject: (project: KanbanProjectCard) => void;
  readonly onSettleProject: (project: KanbanProjectCard) => void;
  readonly onOpenThread: (thread: KanbanThreadCard) => void;
  readonly onPauseThread: (thread: KanbanThreadCard) => void;
  readonly onSnoozeThread: (thread: KanbanThreadCard, choice: SnoozeDurationChoice) => void;
  readonly onWakeThread: (thread: KanbanThreadCard) => void;
  readonly onSettleThread: (thread: KanbanThreadCard) => void;
  readonly onToggleModelFilter: (modelName: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ThreadStatusFilter>("all");

  const q = search.trim().toLowerCase();
  const filteredThreads = !project
    ? []
    : project.threads.filter((thread) => {
        if (statusFilter !== "all" && thread.status !== statusFilter) return false;
        if (!q) return true;
        return (
          thread.title.toLowerCase().includes(q) ||
          thread.groupLabel.toLowerCase().includes(q) ||
          thread.models.some((m) => m.model.toLowerCase().includes(q))
        );
      });

  const presets = buildSnoozePresets(project?.earliestPoolResetAt ?? null, messages);
  const totalSpend = project
    ? formatSpendPair(project.totalEstimatedUsd, usdToIdrRate, currencyMode)
    : null;
  const subSpend = project
    ? formatSpendPair(project.subscriptionEstimatedUsd, usdToIdrRate, currencyMode)
    : null;
  const apiSpend = project ? formatSpendPair(project.apiCostUsd, usdToIdrRate, currencyMode) : null;
  const laneMeta = project ? KANBAN_LANE_META[project.lane] : null;
  const LaneIcon = laneMeta?.icon ?? null;
  const hasShells = project ? project.threads.some((t) => t.shell !== null) : false;
  const isProjectBusy = project
    ? busyKey === `project:${project.key}` || busyKey === project.key
    : false;
  const lowCache =
    project !== null &&
    project.cacheHitPercent !== null &&
    project.cacheHitPercent < minCacheHitPercent;

  return (
    <Sheet open={project !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetPopup side="right" className="max-w-4xl" showCloseButton={false}>
        {project && totalSpend && subSpend && apiSpend && laneMeta && LaneIcon ? (
          <div className="flex h-full min-h-0 flex-col">
            <div className="border-b">
              <SheetHeader>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        aria-hidden
                        className={cn(
                          "size-3 shrink-0 rounded-full",
                          projectColorSwatchClass(project.color),
                        )}
                      />
                      <SheetTitle>
                        <span className="truncate text-lg">{project.title}</span>
                      </SheetTitle>
                      <Badge size="sm" variant={laneMeta.badgeVariant}>
                        <LaneIcon aria-hidden />
                        {messages(laneMeta.label)}
                      </Badge>
                      {project.wrongModelCount > 0 ? (
                        <Badge size="sm" variant="error">
                          <AlertTriangleIcon aria-hidden />
                          <T>
                            <Plural
                              n={project.wrongModelCount}
                              one={
                                <>
                                  <Var>{project.wrongModelCount}</Var> wrong model
                                </>
                              }
                            >
                              <Var>{project.wrongModelCount}</Var> wrong models
                            </Plural>
                          </T>
                        </Badge>
                      ) : null}
                    </div>
                    {project.workspaceRoot ? (
                      <p className="truncate font-mono text-2xs text-muted-foreground">
                        {project.workspaceRoot}
                      </p>
                    ) : null}
                    <p className="text-xs text-muted-foreground tabular-nums">
                      <T>
                        <Plural
                          n={project.threadCount}
                          one={
                            <>
                              <Var>{project.threadCount}</Var> thread
                            </>
                          }
                        >
                          <Var>{project.threadCount}</Var> threads
                        </Plural>{" "}
                        · <Var>{project.runningCount}</Var> running ·{" "}
                        <Var>{project.waitingCount}</Var> waiting · <Var>{project.pausedCount}</Var>{" "}
                        paused · <Var>{project.settledCount}</Var> settled
                      </T>
                    </p>
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={onClose}
                    aria-label={gt`Close project detail`}
                  >
                    <XIcon />
                  </Button>
                </div>

                {/* Action bar */}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {project.isPaused ? (
                    <Button
                      size="xs"
                      disabled={isProjectBusy || !hasShells}
                      onClick={() => onWakeProject(project)}
                    >
                      <PlayIcon />
                      <T>Wake all</T>
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={isProjectBusy || !hasShells}
                        onClick={() => onPauseProject(project)}
                      >
                        <PauseCircleIcon />
                        <T>Pause all</T>
                      </Button>
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={isProjectBusy || !hasShells}
                            />
                          }
                        >
                          <ClockIcon />
                          <T>Snooze</T>
                        </MenuTrigger>
                        <MenuPopup align="start">
                          {presets.map((preset) => (
                            <MenuItem
                              key={preset.label}
                              onClick={() => onSnoozeProject(project, preset)}
                            >
                              <ClockIcon />
                              <span>{preset.label}</span>
                              {preset.kind === "until" ? (
                                <span className="ms-auto ps-3 text-xs text-muted-foreground tabular-nums">
                                  {formatResetCountdown(preset.iso, undefined, messages)}
                                </span>
                              ) : null}
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    </>
                  )}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={isProjectBusy || !hasShells}
                    onClick={() => onSettleProject(project)}
                  >
                    <CheckCircle2Icon />
                    <T>Settle all</T>
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => onEditPolicy(project)}>
                    <ShieldAlertIcon />
                    <T>Model policy</T>
                  </Button>
                </div>
              </SheetHeader>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-5 p-5">
                {/* Summary KPI strip */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border bg-muted/20 p-3 tabular-nums">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>Tokens</T>
                    </span>
                    <div className="mt-1 text-base font-semibold text-foreground">
                      {formatCompactNumber(project.totalTokens)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      <T>
                        <Var>{formatCompactNumber(project.uncachedTokens)}</Var> uncached
                      </T>
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3 tabular-nums">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>Cache Hit</T>
                    </span>
                    <div
                      className={cn(
                        "mt-1 text-base font-semibold",
                        lowCache ? "text-warning-foreground" : "text-foreground",
                      )}
                    >
                      {formatCacheHit(project.cacheHitPercent)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      <T>
                        Floor <Var>{minCacheHitPercent}</Var>%
                      </T>
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3 tabular-nums">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>Avg Tok / Run</T>
                    </span>
                    <div className="mt-1 text-base font-semibold text-foreground">
                      {project.avgTokensPerRun > 0
                        ? formatCompactNumber(project.avgTokensPerRun)
                        : "-"}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      <T>
                        <Var>{project.completedRunsWindow}</Var> runs ·{" "}
                        <Var>{formatAgentDuration(project.windowAgentTimeMs)}</Var>
                      </T>
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3 tabular-nums">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>Spend</T>
                    </span>
                    <div className="mt-1 text-base font-semibold text-foreground">
                      {totalSpend.primary}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      <T>
                        Sub <Var>{subSpend.primary}</Var> · API <Var>{apiSpend.primary}</Var>
                      </T>
                    </div>
                  </div>
                </div>

                {/* Waste flags */}
                {project.wasteFlags.length > 0 ? (
                  <section className="flex flex-col gap-2 rounded-xl border border-warning/35 bg-warning/[0.04] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-warning-foreground">
                        <AlertTriangleIcon className="size-3.5" aria-hidden />
                        <T>Active Waste Alerts</T>
                      </h3>
                      <Button size="xs" variant="outline" onClick={() => onEditPolicy(project)}>
                        <ShieldAlertIcon />
                        <T>Configure policy</T>
                      </Button>
                    </div>
                    <ul className="flex flex-col gap-1.5">
                      {project.wasteFlags.map((flag, idx) => (
                        <li
                          key={`${flag.code}:${flag.model ?? idx}`}
                          className="flex flex-wrap items-center gap-2 text-xs"
                        >
                          <Badge
                            size="sm"
                            variant={flag.severity === "error" ? "error" : "warning"}
                          >
                            <AlertTriangleIcon aria-hidden />
                            {flag.label}
                          </Badge>
                          <span className="text-foreground/90">{flag.detail}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {/* Models breakdown */}
                <section className="flex flex-col gap-2">
                  <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    <T>Models Used</T>
                  </h3>
                  {project.models.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No model runs recorded in this window.</T>
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {project.models.map((model) => {
                        const modelSpend = formatSpendPair(
                          model.costUsd,
                          usdToIdrRate,
                          currencyMode,
                        );
                        return (
                          <div
                            key={`${model.provider}:${model.instanceId ?? ""}:${model.model}:${model.poolKey}:${model.compliance}`}
                            className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border bg-card px-2 py-1.5 text-xs tabular-nums"
                          >
                            <ModelComplianceChip
                              model={model}
                              isFiltered={modelFilter?.toLowerCase() === model.model.toLowerCase()}
                              onToggleFilter={onToggleModelFilter}
                            />
                            <span className="text-muted-foreground">
                              {model.runs}r · {formatCompactNumber(model.totalTokens)}
                              {model.costUsd > 0 ? ` · ${modelSpend.primary}` : ""}
                            </span>
                            {model.compliance === "wrong_model" ? (
                              <Badge size="sm" variant="error">
                                <T>Wrong model</T>
                              </Badge>
                            ) : model.compliance === "expensive_flag" ? (
                              <Badge size="sm" variant="warning">
                                <T>Expensive</T>
                              </Badge>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Threads table */}
                <section className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      <T>
                        Threads (<Var>{filteredThreads.length}</Var> of{" "}
                        <Var>{project.threads.length}</Var>)
                      </T>
                    </h3>
                    <div className="flex flex-wrap items-center gap-2">
                      <InputGroup className="w-48">
                        <InputGroupAddon align="inline-start">
                          <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                        </InputGroupAddon>
                        <InputGroupInput
                          size="compact"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          placeholder={gt`Filter threads…`}
                        />
                      </InputGroup>
                      <div
                        role="group"
                        aria-label={gt`Filter threads by status`}
                        className="flex items-center rounded-md border bg-muted/40 p-0.5 text-xs"
                      >
                        {STATUS_FILTERS.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            aria-pressed={statusFilter === st.id}
                            onClick={() => setStatusFilter(st.id)}
                            className={cn(
                              "cursor-pointer rounded px-2 py-0.5 transition-colors",
                              statusFilter === st.id
                                ? "bg-background font-medium text-foreground shadow-xs"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {messages(st.label)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {filteredThreads.length === 0 ? (
                    <div className="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground">
                      <T>No threads match the current filter.</T>
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-lg border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>
                              <T>Thread</T>
                            </TableHead>
                            <TableHead>
                              <T>Status</T>
                            </TableHead>
                            <TableHead>
                              <T>Models</T>
                            </TableHead>
                            <TableHead className="text-right">
                              <T>Tokens</T>
                            </TableHead>
                            <TableHead className="text-right">
                              <T>Cache</T>
                            </TableHead>
                            <TableHead className="text-right">
                              <T>Tok/Run</T>
                            </TableHead>
                            <TableHead className="text-right">
                              <T>Spend</T>
                            </TableHead>
                            <TableHead className="text-right">
                              <T>Actions</T>
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredThreads.map((thread) => {
                            const statusMeta = STATUS_BADGE_META[thread.status];
                            const tSpend = formatSpendPair(
                              thread.totalEstimatedUsd,
                              usdToIdrRate,
                              currencyMode,
                            );
                            const tLowCache =
                              thread.cacheHitPercent !== null &&
                              thread.cacheHitPercent < minCacheHitPercent;
                            const isBusy = busyKey === thread.key;
                            return (
                              <TableRow key={thread.key}>
                                <TableCell>
                                  <div className="flex max-w-52 flex-col gap-0.5">
                                    <span className="truncate font-medium text-foreground">
                                      {thread.title}
                                    </span>
                                    <span className="truncate text-2xs text-muted-foreground">
                                      {thread.groupLabel}
                                    </span>
                                    {thread.wasteFlags.length > 0 ? (
                                      <div className="flex flex-wrap gap-1 pt-0.5">
                                        {thread.wasteFlags.slice(0, 2).map((flag, idx) => (
                                          <WasteFlagBadge
                                            key={`${flag.code}:${flag.model ?? idx}`}
                                            flag={flag}
                                          />
                                        ))}
                                      </div>
                                    ) : null}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="flex flex-col items-start gap-0.5">
                                    <Badge size="sm" variant={statusMeta.variant}>
                                      {messages(statusMeta.label)}
                                    </Badge>
                                    {thread.status === "paused" && thread.snoozedUntil ? (
                                      <span className="text-3xs text-muted-foreground tabular-nums">
                                        {formatResetCountdown(
                                          thread.snoozedUntil,
                                          undefined,
                                          messages,
                                        )}
                                      </span>
                                    ) : null}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="flex max-w-44 flex-wrap gap-1">
                                    {thread.models.length === 0 ? (
                                      <span className="text-xs text-muted-foreground">-</span>
                                    ) : (
                                      thread.models
                                        .slice(0, 2)
                                        .map((model) => (
                                          <ModelComplianceChip
                                            key={`${model.provider}:${model.instanceId ?? ""}:${model.model}:${model.poolKey}:${model.compliance}`}
                                            model={model}
                                            isFiltered={
                                              modelFilter?.toLowerCase() ===
                                              model.model.toLowerCase()
                                            }
                                            onToggleFilter={onToggleModelFilter}
                                          />
                                        ))
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span className="text-xs tabular-nums">
                                    {formatCompactNumber(thread.totalTokens)}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span
                                    className={cn(
                                      "text-xs tabular-nums",
                                      tLowCache && "font-medium text-warning-foreground",
                                    )}
                                  >
                                    {formatCacheHit(thread.cacheHitPercent)}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span className="text-xs tabular-nums">
                                    {thread.avgTokensPerRun > 0
                                      ? formatCompactNumber(thread.avgTokensPerRun)
                                      : "-"}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span className="text-xs font-medium tabular-nums">
                                    {tSpend.primary}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="inline-flex items-center gap-1">
                                    {thread.environmentId ? (
                                      <Tooltip>
                                        <TooltipTrigger
                                          render={
                                            <Button
                                              size="icon-xs"
                                              variant="ghost"
                                              aria-label={gt`Open ${{ title: thread.title }}`}
                                              onClick={() => onOpenThread(thread)}
                                            />
                                          }
                                        >
                                          <ArrowUpRightIcon />
                                        </TooltipTrigger>
                                        <TooltipPopup>{gt`Open thread`}</TooltipPopup>
                                      </Tooltip>
                                    ) : null}
                                    {thread.shell ? (
                                      thread.status === "paused" ? (
                                        <Button
                                          size="icon-xs"
                                          variant="ghost"
                                          aria-label={gt`Wake ${{ title: thread.title }}`}
                                          disabled={isBusy}
                                          onClick={() => onWakeThread(thread)}
                                        >
                                          <PlayIcon />
                                        </Button>
                                      ) : (
                                        <>
                                          <Button
                                            size="icon-xs"
                                            variant="ghost"
                                            aria-label={gt`Pause ${{ title: thread.title }}`}
                                            disabled={isBusy}
                                            onClick={() => onPauseThread(thread)}
                                          >
                                            <PauseCircleIcon />
                                          </Button>
                                          <Menu>
                                            <MenuTrigger
                                              render={
                                                <Button
                                                  size="icon-xs"
                                                  variant="ghost"
                                                  aria-label={gt`Snooze ${{ title: thread.title }}`}
                                                  disabled={isBusy}
                                                />
                                              }
                                            >
                                              <ClockIcon />
                                            </MenuTrigger>
                                            <MenuPopup align="end">
                                              {presets.map((preset) => (
                                                <MenuItem
                                                  key={preset.label}
                                                  onClick={() => onSnoozeThread(thread, preset)}
                                                >
                                                  <ClockIcon />
                                                  <span>{preset.label}</span>
                                                </MenuItem>
                                              ))}
                                            </MenuPopup>
                                          </Menu>
                                          <Button
                                            size="icon-xs"
                                            variant="ghost"
                                            aria-label={gt`Settle ${{ title: thread.title }}`}
                                            disabled={isBusy}
                                            onClick={() => onSettleThread(thread)}
                                          >
                                            <CheckCircle2Icon />
                                          </Button>
                                        </>
                                      )
                                    ) : null}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </section>
              </div>
            </ScrollArea>
          </div>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
