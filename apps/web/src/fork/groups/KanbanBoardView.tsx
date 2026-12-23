import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { msg, Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  ClockIcon,
  Columns3Icon,
  GripVerticalIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  PlayIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { PROJECT_ICON_COLORS } from "../../projectIconColors";
import { formatCompactNumber, formatResetCountdown, formatSpendPair } from "./groupFormatting";
import type {
  KanbanBoardModel,
  KanbanLaneId,
  KanbanProjectCard,
  KanbanThreadCard,
  ModelUsageWithCompliance,
  WasteFlag,
} from "./projectWasteModel";
import { buildSnoozePresets, type SnoozeDurationChoice } from "./useGroupActions";

const PROJECT_SWATCH_MAP = new Map<string, string>(
  PROJECT_ICON_COLORS.map((item) => [item.value, item.swatchClassName]),
);

export function projectColorSwatchClass(color: string | null): string {
  if (!color) return "bg-muted-foreground/55";
  return PROJECT_SWATCH_MAP.get(color) ?? "bg-muted-foreground/55";
}

export function formatCacheHit(percent: number | null): string {
  if (percent === null || !Number.isFinite(percent)) return "-";
  return `${Math.round(percent)}%`;
}

export const KANBAN_LANE_META: Record<
  KanbanLaneId,
  {
    readonly label: string;
    readonly icon: typeof AlertTriangleIcon;
    readonly toneClass: string;
    readonly ringClass: string;
    readonly badgeVariant: "error" | "warning" | "info" | "secondary" | "success" | "outline";
  }
> = {
  attention: {
    label: msg("Attention & Waste"),
    icon: AlertTriangleIcon,
    toneClass: "text-warning-foreground",
    ringClass: "ring-warning/50 bg-warning/[0.06]",
    badgeVariant: "warning",
  },
  running: {
    label: msg("Running"),
    icon: PlayCircleIcon,
    toneClass: "text-info-foreground",
    ringClass: "ring-info/50 bg-info/[0.06]",
    badgeVariant: "info",
  },
  idle: {
    label: msg("Idle"),
    icon: CircleDashedIcon,
    toneClass: "text-muted-foreground",
    ringClass: "ring-ring/45 bg-accent/40",
    badgeVariant: "outline",
  },
  paused: {
    label: msg("Paused"),
    icon: PauseCircleIcon,
    toneClass: "text-muted-foreground",
    ringClass: "ring-ring/50 bg-muted/60",
    badgeVariant: "secondary",
  },
  settled: {
    label: msg("Settled"),
    icon: CheckCircle2Icon,
    toneClass: "text-success-foreground",
    ringClass: "ring-success/50 bg-success/[0.06]",
    badgeVariant: "success",
  },
};

const PRIMARY_LANES: ReadonlyArray<KanbanLaneId> = ["attention", "running", "idle", "paused"];

export function WasteFlagBadge({ flag }: { readonly flag: WasteFlag }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge variant={flag.severity === "error" ? "error" : "warning"} className="max-w-full" />
        }
      >
        <AlertTriangleIcon aria-hidden />
        <span className="truncate">{flag.label}</span>
      </TooltipTrigger>
      <TooltipPopup>{flag.detail}</TooltipPopup>
    </Tooltip>
  );
}

export function ModelComplianceChip({
  model,
  isFiltered,
  onToggleFilter,
}: {
  readonly model: ModelUsageWithCompliance;
  readonly isFiltered: boolean;
  readonly onToggleFilter: (modelName: string) => void;
}) {
  const gt = useGT();
  const isWrong = model.compliance === "wrong_model";
  const isExpensive = model.compliance === "expensive_flag";
  const tooltipText = model.complianceReason
    ? gt`${{ model: model.model }} · ${{ reason: model.complianceReason }} · ${{ tokens: formatCompactNumber(model.totalTokens) }} tok`
    : gt`${{ model: model.model }} · ${{ tokens: formatCompactNumber(model.totalTokens) }} tok · Click to filter`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFilter(model.model);
            }}
            aria-pressed={isFiltered}
            className={cn(
              "inline-flex max-w-full cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-2xs leading-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isWrong
                ? "border-destructive/50 bg-destructive/12 text-destructive-foreground hover:bg-destructive/20"
                : isExpensive
                  ? "border-warning/45 bg-warning/12 text-warning-foreground hover:bg-warning/20"
                  : "border-border/80 bg-muted/40 text-foreground/85 hover:bg-accent/60",
              isFiltered && "ring-1 ring-primary",
            )}
          />
        }
      >
        {isWrong || isExpensive ? (
          <AlertTriangleIcon className="size-2.5 shrink-0" aria-hidden />
        ) : (
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current opacity-45" />
        )}
        <span className="truncate">{model.model}</span>
      </TooltipTrigger>
      <TooltipPopup>{tooltipText}</TooltipPopup>
    </Tooltip>
  );
}

type DragItemData =
  | { readonly kind: "project"; readonly project: KanbanProjectCard }
  | { readonly kind: "thread"; readonly thread: KanbanThreadCard };

function KanbanCardMetricsStrip({
  totalTokens,
  cacheHitPercent,
  minCacheHitPercent,
  avgTokensPerRun,
  spendUsd,
  subSpendUsd,
  apiSpendUsd,
  currencyMode,
  usdToIdrRate,
}: {
  readonly totalTokens: number;
  readonly cacheHitPercent: number | null;
  readonly minCacheHitPercent: number;
  readonly avgTokensPerRun: number;
  readonly spendUsd: number;
  readonly subSpendUsd: number;
  readonly apiSpendUsd: number;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
}) {
  const gt = useGT();
  const totalSpend = formatSpendPair(spendUsd, usdToIdrRate, currencyMode);
  const subSpend = formatSpendPair(subSpendUsd, usdToIdrRate, currencyMode);
  const apiSpend = formatSpendPair(apiSpendUsd, usdToIdrRate, currencyMode);
  const lowCache = cacheHitPercent !== null && cacheHitPercent < minCacheHitPercent;

  return (
    <div className="grid grid-cols-4 gap-1 rounded-md border border-border/50 bg-muted/35 px-2 py-1.5 tabular-nums">
      <div className="flex min-w-0 flex-col">
        <span className="text-3xs text-muted-foreground">
          <T>Tokens</T>
        </span>
        <span className="truncate text-2xs font-medium text-foreground">
          {formatCompactNumber(totalTokens)}
        </span>
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="text-3xs text-muted-foreground">
          <T>Cache</T>
        </span>
        <span
          className={cn(
            "truncate text-2xs font-medium",
            lowCache ? "text-warning-foreground" : "text-foreground",
          )}
        >
          {formatCacheHit(cacheHitPercent)}
        </span>
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="text-3xs text-muted-foreground">
          <T>Tok/Run</T>
        </span>
        <span className="truncate text-2xs font-medium text-foreground">
          {avgTokensPerRun > 0 ? formatCompactNumber(avgTokensPerRun) : "-"}
        </span>
      </div>
      <Tooltip>
        <TooltipTrigger render={<div className="flex min-w-0 flex-col text-right" />}>
          <span className="text-3xs text-muted-foreground">
            <T>Spend</T>
          </span>
          <span className="truncate text-2xs font-semibold text-foreground">
            {totalSpend.primary}
          </span>
        </TooltipTrigger>
        <TooltipPopup>
          {gt`Subscription: ${{ sub: subSpend.primary }} · API: ${{ api: apiSpend.primary }}`}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

function ProjectCardItem({
  project,
  currencyMode,
  usdToIdrRate,
  minCacheHitPercent,
  modelFilter,
  busyKey,
  onInspectProject,
  onEditPolicy,
  onPauseProject,
  onSnoozeProject,
  onWakeProject,
  onSettleProject,
  onToggleModelFilter,
}: {
  readonly project: KanbanProjectCard;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly minCacheHitPercent: number;
  readonly modelFilter: string | null;
  readonly busyKey: string | null;
  readonly onInspectProject: (project: KanbanProjectCard) => void;
  readonly onEditPolicy: (project: KanbanProjectCard) => void;
  readonly onPauseProject: (project: KanbanProjectCard) => void;
  readonly onSnoozeProject: (project: KanbanProjectCard, choice: SnoozeDurationChoice) => void;
  readonly onWakeProject: (project: KanbanProjectCard) => void;
  readonly onSettleProject: (project: KanbanProjectCard) => void;
  readonly onToggleModelFilter: (modelName: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const dragData: DragItemData = { kind: "project", project };
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `project:${project.key}`,
    data: dragData,
  });
  const isBusy = busyKey === `project:${project.key}` || busyKey === project.key;
  const hasShells = project.threads.some((t) => t.shell !== null);
  const allSettled = project.threadCount > 0 && project.settledCount === project.threadCount;
  const presets = buildSnoozePresets(project.earliestPoolResetAt, messages);
  const visibleFlags = project.wasteFlags.slice(0, 3);
  const extraFlags = project.wasteFlags.length - visibleFlags.length;
  const visibleModels = project.models.slice(0, 3);
  const extraModels = project.models.length - visibleModels.length;

  return (
    <article
      ref={setNodeRef}
      data-testid={`kanban-project-card-${project.projectId ?? project.key}`}
      className={cn(
        "flex flex-col gap-2.5 rounded-lg border border-border/80 bg-card p-3 shadow-xs/40 transition-colors hover:border-border dark:bg-card/95",
        project.wrongModelCount > 0 && "border-destructive/45 bg-destructive/[0.03]",
        project.wrongModelCount === 0 &&
          project.wasteFlags.length > 0 &&
          "border-warning/40 bg-warning/[0.02]",
        (project.isPaused || allSettled) && "opacity-80",
        isDragging && "opacity-35 ring-1 ring-primary/50",
      )}
    >
      {/* Header */}
      <div className="flex items-start gap-1.5">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={gt`Drag ${{ project: project.title }}`}
          className="mt-0.5 inline-flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/70 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
        >
          <GripVerticalIcon className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => onInspectProject(project)}
          className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div className="flex w-full min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className={cn(
                "size-2.5 shrink-0 rounded-full",
                projectColorSwatchClass(project.color),
              )}
            />
            <span className="truncate text-sm font-semibold text-foreground">{project.title}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
            <span>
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
                </Plural>
              </T>
            </span>
            {project.runningCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-info-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-info" />
                <T>
                  <Var>{project.runningCount}</Var> run
                </T>
              </span>
            ) : null}
            {project.waitingCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-warning-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-warning" />
                <T>
                  <Var>{project.waitingCount}</Var> wait
                </T>
              </span>
            ) : null}
            {project.pausedCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground" />
                <T>
                  <Var>{project.pausedCount}</Var> paused
                </T>
              </span>
            ) : null}
            {project.settledCount > 0 && project.settledCount < project.threadCount ? (
              <span className="inline-flex items-center gap-1 text-success-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-success" />
                <T>
                  <Var>{project.settledCount}</Var> done
                </T>
              </span>
            ) : null}
          </div>
        </button>
      </div>

      {/* Waste flags */}
      {visibleFlags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {visibleFlags.map((flag, idx) => (
            <WasteFlagBadge key={`${flag.code}:${flag.model ?? idx}`} flag={flag} />
          ))}
          {extraFlags > 0 ? (
            <Badge size="sm" variant="outline">
              +{extraFlags}
            </Badge>
          ) : null}
        </div>
      ) : null}

      {/* Models */}
      {visibleModels.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {visibleModels.map((model) => (
            <ModelComplianceChip
              key={`${model.provider}:${model.instanceId ?? ""}:${model.model}:${model.poolKey}:${model.compliance}`}
              model={model}
              isFiltered={modelFilter?.toLowerCase() === model.model.toLowerCase()}
              onToggleFilter={onToggleModelFilter}
            />
          ))}
          {extraModels > 0 ? (
            <Badge size="sm" variant="outline">
              +{extraModels}
            </Badge>
          ) : null}
        </div>
      ) : null}

      {/* Metrics */}
      <KanbanCardMetricsStrip
        totalTokens={project.totalTokens}
        cacheHitPercent={project.cacheHitPercent}
        minCacheHitPercent={minCacheHitPercent}
        avgTokensPerRun={project.avgTokensPerRun}
        spendUsd={project.totalEstimatedUsd}
        subSpendUsd={project.subscriptionEstimatedUsd}
        apiSpendUsd={project.apiCostUsd}
        currencyMode={currencyMode}
        usdToIdrRate={usdToIdrRate}
      />

      {/* Quick actions */}
      <div className="flex items-center justify-between gap-1 pt-0.5">
        <div className="flex items-center gap-1">
          <Button size="xs" variant="ghost" onClick={() => onInspectProject(project)}>
            <ChevronRightIcon />
            <T>Details</T>
          </Button>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Model policy for ${{ project: project.title }}`}
                  onClick={() => onEditPolicy(project)}
                />
              }
            >
              <ShieldAlertIcon />
            </TooltipTrigger>
            <TooltipPopup>{gt`Model policy`}</TooltipPopup>
          </Tooltip>
        </div>

        <div className="flex items-center gap-1">
          {project.isPaused ? (
            <Button
              size="xs"
              variant="outline"
              disabled={isBusy || !hasShells}
              onClick={() => onWakeProject(project)}
            >
              <PlayIcon />
              <T>Wake</T>
            </Button>
          ) : (
            <>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="outline"
                      disabled={isBusy || !hasShells}
                      aria-label={gt`Pause ${{ project: project.title }}`}
                      onClick={() => onPauseProject(project)}
                    />
                  }
                >
                  <PauseCircleIcon />
                </TooltipTrigger>
                <TooltipPopup>{gt`Pause project threads`}</TooltipPopup>
              </Tooltip>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="outline"
                      disabled={isBusy || !hasShells}
                      aria-label={gt`Snooze ${{ project: project.title }}`}
                    />
                  }
                >
                  <ClockIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  {presets.map((preset) => (
                    <MenuItem key={preset.label} onClick={() => onSnoozeProject(project, preset)}>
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
          {!allSettled && hasShells ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={isBusy}
                    aria-label={gt`Settle ${{ project: project.title }}`}
                    onClick={() => onSettleProject(project)}
                  />
                }
              >
                <CheckCircle2Icon />
              </TooltipTrigger>
              <TooltipPopup>{gt`Settle project threads`}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function ThreadCardItem({
  thread,
  currencyMode,
  usdToIdrRate,
  minCacheHitPercent,
  modelFilter,
  busyKey,
  onOpenThread,
  onPauseThread,
  onSnoozeThread,
  onWakeThread,
  onSettleThread,
  onToggleModelFilter,
}: {
  readonly thread: KanbanThreadCard;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly minCacheHitPercent: number;
  readonly modelFilter: string | null;
  readonly busyKey: string | null;
  readonly onOpenThread: (thread: KanbanThreadCard) => void;
  readonly onPauseThread: (thread: KanbanThreadCard) => void;
  readonly onSnoozeThread: (thread: KanbanThreadCard, choice: SnoozeDurationChoice) => void;
  readonly onWakeThread: (thread: KanbanThreadCard) => void;
  readonly onSettleThread: (thread: KanbanThreadCard) => void;
  readonly onToggleModelFilter: (modelName: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const dragData: DragItemData = { kind: "thread", thread };
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `thread:${thread.key}`,
    data: dragData,
  });
  const isBusy = busyKey === thread.key;
  const presets = buildSnoozePresets(null, messages);
  const visibleFlags = thread.wasteFlags.slice(0, 2);
  const visibleModels = thread.models.slice(0, 2);
  const extraModels = thread.models.length - visibleModels.length;

  return (
    <article
      ref={setNodeRef}
      data-testid={`kanban-thread-card-${thread.threadId}`}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border/80 bg-card p-3 shadow-xs/40 transition-colors hover:border-border dark:bg-card/95",
        thread.wrongModelCount > 0 && "border-destructive/45 bg-destructive/[0.03]",
        thread.wrongModelCount === 0 &&
          thread.wasteFlags.length > 0 &&
          "border-warning/40 bg-warning/[0.02]",
        (thread.status === "paused" || thread.status === "settled") && "opacity-80",
        isDragging && "opacity-35 ring-1 ring-primary/50",
      )}
    >
      {/* Project & group eyebrow */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={gt`Drag ${{ thread: thread.title }}`}
          className="inline-flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/70 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
        >
          <GripVerticalIcon className="size-3.5" aria-hidden />
        </button>
        <Badge size="sm" variant="outline" className="max-w-36">
          <span
            aria-hidden
            className={cn(
              "size-2 shrink-0 rounded-full",
              projectColorSwatchClass(thread.projectColor),
            )}
          />
          <span className="truncate">{thread.projectTitle}</span>
        </Badge>
        <span className="truncate text-2xs text-muted-foreground">{thread.groupLabel}</span>
      </div>

      {/* Thread title */}
      <button
        type="button"
        onClick={() => onOpenThread(thread)}
        className="cursor-pointer truncate rounded text-left text-sm font-semibold text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {thread.title}
      </button>

      {/* Snooze countdown if paused */}
      {thread.status === "paused" && thread.snoozedUntil ? (
        <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground tabular-nums">
          <ClockIcon className="size-3" aria-hidden />
          {formatResetCountdown(thread.snoozedUntil, undefined, messages)}
        </span>
      ) : null}

      {/* Waste flags */}
      {visibleFlags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {visibleFlags.map((flag, idx) => (
            <WasteFlagBadge key={`${flag.code}:${flag.model ?? idx}`} flag={flag} />
          ))}
        </div>
      ) : null}

      {/* Models */}
      {visibleModels.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {visibleModels.map((model) => (
            <ModelComplianceChip
              key={`${model.provider}:${model.instanceId ?? ""}:${model.model}:${model.poolKey}:${model.compliance}`}
              model={model}
              isFiltered={modelFilter?.toLowerCase() === model.model.toLowerCase()}
              onToggleFilter={onToggleModelFilter}
            />
          ))}
          {extraModels > 0 ? (
            <Badge size="sm" variant="outline">
              +{extraModels}
            </Badge>
          ) : null}
        </div>
      ) : null}

      <KanbanCardMetricsStrip
        totalTokens={thread.totalTokens}
        cacheHitPercent={thread.cacheHitPercent}
        minCacheHitPercent={minCacheHitPercent}
        avgTokensPerRun={thread.avgTokensPerRun}
        spendUsd={thread.totalEstimatedUsd}
        subSpendUsd={thread.subscriptionEstimatedUsd}
        apiSpendUsd={thread.apiCostUsd}
        currencyMode={currencyMode}
        usdToIdrRate={usdToIdrRate}
      />

      {/* Actions */}
      <div className="flex items-center justify-between gap-1 pt-0.5">
        <Button
          size="xs"
          variant="ghost"
          disabled={!thread.environmentId}
          onClick={() => onOpenThread(thread)}
        >
          <ArrowUpRightIcon />
          <T>Open</T>
        </Button>

        {thread.shell ? (
          <div className="flex items-center gap-1">
            {thread.status === "paused" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={isBusy}
                onClick={() => onWakeThread(thread)}
              >
                <PlayIcon />
                <T>Wake</T>
              </Button>
            ) : (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={isBusy}
                        aria-label={gt`Pause ${{ title: thread.title }}`}
                        onClick={() => onPauseThread(thread)}
                      />
                    }
                  >
                    <PauseCircleIcon />
                  </TooltipTrigger>
                  <TooltipPopup>{gt`Pause thread`}</TooltipPopup>
                </Tooltip>
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={isBusy}
                        aria-label={gt`Snooze ${{ title: thread.title }}`}
                      />
                    }
                  >
                    <ClockIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {presets.map((preset) => (
                      <MenuItem key={preset.label} onClick={() => onSnoozeThread(thread, preset)}>
                        <ClockIcon />
                        <span>{preset.label}</span>
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              </>
            )}
            {thread.status !== "settled" ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={isBusy}
                      aria-label={gt`Settle ${{ title: thread.title }}`}
                      onClick={() => onSettleThread(thread)}
                    />
                  }
                >
                  <CheckCircle2Icon />
                </TooltipTrigger>
                <TooltipPopup>{gt`Settle thread`}</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function KanbanLaneColumn({
  laneId,
  count,
  subtitle,
  isDraggingAny,
  children,
}: {
  readonly laneId: KanbanLaneId;
  readonly count: number;
  readonly subtitle: string | null;
  readonly isDraggingAny: boolean;
  readonly children: React.ReactNode;
}) {
  const messages = useMessages();
  const meta = KANBAN_LANE_META[laneId];
  const Icon = meta.icon;
  const { setNodeRef, isOver } = useDroppable({ id: `lane:${laneId}` });

  return (
    <section
      ref={setNodeRef}
      aria-label={messages(meta.label)}
      data-kanban-lane={laneId}
      className={cn(
        "flex min-h-40 min-w-0 flex-col gap-2.5 rounded-xl border border-border/65 bg-muted/35 p-2.5 transition-shadow dark:bg-muted/20",
        isDraggingAny && laneId !== "attention" && "border-dashed border-border",
        isOver && laneId !== "attention" && cn("ring-2", meta.ringClass),
      )}
    >
      <header className="flex items-center justify-between gap-2 px-1 py-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon className={cn("size-3.5 shrink-0", meta.toneClass)} aria-hidden />
          <h2 className="truncate text-xs font-semibold tracking-tight text-foreground">
            {messages(meta.label)}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {subtitle ? (
            <span className="text-3xs font-medium text-muted-foreground tabular-nums">
              {subtitle}
            </span>
          ) : null}
          <Badge size="sm" variant={count > 0 ? meta.badgeVariant : "outline"}>
            {count}
          </Badge>
        </div>
      </header>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

function SettledLaneDrawer({
  count,
  expanded,
  onToggle,
  isDraggingAny,
  children,
}: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly isDraggingAny: boolean;
  readonly children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: "lane:settled" });

  return (
    <section
      ref={setNodeRef}
      data-kanban-lane="settled"
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border border-dashed border-border/75 bg-muted/20 p-2.5 transition-shadow",
        isDraggingAny && "border-success/50",
        isOver && "ring-2 ring-success/50 bg-success/[0.06]",
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-1 py-0.5 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          {expanded ? (
            <ChevronDownIcon className="size-3.5 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-3.5 text-muted-foreground" aria-hidden />
          )}
          <CheckCircle2Icon className="size-3.5 text-success-foreground" aria-hidden />
          <T>Settled</T>
          <Badge size="sm" variant={count > 0 ? "success" : "outline"}>
            {count}
          </Badge>
        </span>
        <span className="text-2xs text-muted-foreground">
          {isDraggingAny ? <T>Drop here to settle</T> : expanded ? <T>Hide</T> : <T>Show</T>}
        </span>
      </button>
      {expanded ? (
        count > 0 ? (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">{children}</div>
        ) : (
          <div className="rounded-lg border border-dashed border-border/60 py-5 text-center text-xs text-muted-foreground">
            <T>No settled items</T>
          </div>
        )
      ) : null}
    </section>
  );
}

export function KanbanBoardView({
  boardModel,
  cardMode,
  currencyMode,
  usdToIdrRate,
  minCacheHitPercent,
  modelFilter,
  hasActiveFilters,
  busyKey,
  onClearFilters,
  onToggleModelFilter,
  onInspectProject,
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
}: {
  readonly boardModel: KanbanBoardModel;
  readonly cardMode: "projects" | "threads";
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly minCacheHitPercent: number;
  readonly modelFilter: string | null;
  readonly hasActiveFilters: boolean;
  readonly busyKey: string | null;
  readonly onClearFilters: () => void;
  readonly onToggleModelFilter: (modelName: string) => void;
  readonly onInspectProject: (project: KanbanProjectCard) => void;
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
}) {
  const gt = useGT();
  const [settledExpanded, setSettledExpanded] = useState(false);
  const [activeDrag, setActiveDrag] = useState<DragItemData | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  );

  const totalItems =
    cardMode === "projects" ? boardModel.projects.length : boardModel.threads.length;

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as DragItemData | undefined;
    setActiveDrag(data ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const data = event.active.data.current as DragItemData | undefined;
    const overId = typeof event.over?.id === "string" ? event.over.id : null;
    setActiveDrag(null);
    if (!data || !overId || !overId.startsWith("lane:")) return;
    const targetLane = overId.slice("lane:".length) as KanbanLaneId;
    if (targetLane === "attention") return;

    if (data.kind === "project") {
      if (data.project.lane === targetLane) return;
      if (targetLane === "paused") onPauseProject(data.project);
      else if (targetLane === "settled") onSettleProject(data.project);
      else if (targetLane === "running" || targetLane === "idle") onWakeProject(data.project);
    } else {
      if (data.thread.lane === targetLane) return;
      if (targetLane === "paused") onPauseThread(data.thread);
      else if (targetLane === "settled") onSettleThread(data.thread);
      else if (targetLane === "running" || targetLane === "idle") onWakeThread(data.thread);
    }
  };

  if (totalItems === 0) {
    return (
      <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed bg-muted/15 p-10 text-center">
        <Columns3Icon className="size-8 text-muted-foreground/60" aria-hidden />
        <p className="text-sm font-medium text-foreground">
          {hasActiveFilters ? (
            <T>No cards match the active filters</T>
          ) : (
            <T>No projects or threads to display</T>
          )}
        </p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {hasActiveFilters ? (
            <T>Clear your search, model, or flagged filter to view all projects on the board.</T>
          ) : (
            <T>Add a project or start a thread to monitor token spend and model usage here.</T>
          )}
        </p>
        {hasActiveFilters ? (
          <Button size="xs" variant="outline" onClick={onClearFilters}>
            <RotateCcwIcon />
            <T>Clear filters</T>
          </Button>
        ) : null}
      </div>
    );
  }

  const settledProjects = boardModel.projectLanes.settled;
  const settledThreads = boardModel.threadLanes.settled;
  const settledCount = cardMode === "projects" ? settledProjects.length : settledThreads.length;

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveDrag(null)}
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2 xl:grid-cols-4">
          {PRIMARY_LANES.map((laneId) => {
            const projects = boardModel.projectLanes[laneId];
            const threads = boardModel.threadLanes[laneId];
            const count = cardMode === "projects" ? projects.length : threads.length;
            const wrongInLane =
              cardMode === "projects"
                ? projects.filter((p) => p.wrongModelCount > 0).length
                : threads.filter((t) => t.wrongModelCount > 0).length;
            const subtitle =
              laneId === "attention" && wrongInLane > 0
                ? gt`${{ count: wrongInLane }} wrong model`
                : null;

            return (
              <KanbanLaneColumn
                key={laneId}
                laneId={laneId}
                count={count}
                subtitle={subtitle}
                isDraggingAny={activeDrag !== null}
              >
                {count === 0 ? (
                  <div className="rounded-lg border border-dashed border-border/60 px-3 py-6 text-center text-xs text-muted-foreground">
                    {activeDrag !== null && laneId !== "attention" ? (
                      laneId === "paused" ? (
                        <T>Drop to pause</T>
                      ) : (
                        <T>Drop to wake</T>
                      )
                    ) : cardMode === "projects" ? (
                      <T>No projects</T>
                    ) : (
                      <T>No threads</T>
                    )}
                  </div>
                ) : cardMode === "projects" ? (
                  projects.map((project) => (
                    <ProjectCardItem
                      key={project.key}
                      project={project}
                      currencyMode={currencyMode}
                      usdToIdrRate={usdToIdrRate}
                      minCacheHitPercent={minCacheHitPercent}
                      modelFilter={modelFilter}
                      busyKey={busyKey}
                      onInspectProject={onInspectProject}
                      onEditPolicy={onEditPolicy}
                      onPauseProject={onPauseProject}
                      onSnoozeProject={onSnoozeProject}
                      onWakeProject={onWakeProject}
                      onSettleProject={onSettleProject}
                      onToggleModelFilter={onToggleModelFilter}
                    />
                  ))
                ) : (
                  threads.map((thread) => (
                    <ThreadCardItem
                      key={thread.key}
                      thread={thread}
                      currencyMode={currencyMode}
                      usdToIdrRate={usdToIdrRate}
                      minCacheHitPercent={minCacheHitPercent}
                      modelFilter={modelFilter}
                      busyKey={busyKey}
                      onOpenThread={onOpenThread}
                      onPauseThread={onPauseThread}
                      onSnoozeThread={onSnoozeThread}
                      onWakeThread={onWakeThread}
                      onSettleThread={onSettleThread}
                      onToggleModelFilter={onToggleModelFilter}
                    />
                  ))
                )}
              </KanbanLaneColumn>
            );
          })}
        </div>

        <SettledLaneDrawer
          count={settledCount}
          expanded={settledExpanded}
          onToggle={() => setSettledExpanded((prev) => !prev)}
          isDraggingAny={activeDrag !== null}
        >
          {cardMode === "projects"
            ? settledProjects.map((project) => (
                <ProjectCardItem
                  key={project.key}
                  project={project}
                  currencyMode={currencyMode}
                  usdToIdrRate={usdToIdrRate}
                  minCacheHitPercent={minCacheHitPercent}
                  modelFilter={modelFilter}
                  busyKey={busyKey}
                  onInspectProject={onInspectProject}
                  onEditPolicy={onEditPolicy}
                  onPauseProject={onPauseProject}
                  onSnoozeProject={onSnoozeProject}
                  onWakeProject={onWakeProject}
                  onSettleProject={onSettleProject}
                  onToggleModelFilter={onToggleModelFilter}
                />
              ))
            : settledThreads.map((thread) => (
                <ThreadCardItem
                  key={thread.key}
                  thread={thread}
                  currencyMode={currencyMode}
                  usdToIdrRate={usdToIdrRate}
                  minCacheHitPercent={minCacheHitPercent}
                  modelFilter={modelFilter}
                  busyKey={busyKey}
                  onOpenThread={onOpenThread}
                  onPauseThread={onPauseThread}
                  onSnoozeThread={onSnoozeThread}
                  onWakeThread={onWakeThread}
                  onSettleThread={onSettleThread}
                  onToggleModelFilter={onToggleModelFilter}
                />
              ))}
        </SettledLaneDrawer>
      </div>

      <DragOverlay>
        {activeDrag ? (
          <div className="w-64 rounded-lg border border-primary/50 bg-card p-3 shadow-lg">
            <div className="flex items-center gap-2">
              <span
                aria-hidden
                className={cn(
                  "size-2.5 shrink-0 rounded-full",
                  projectColorSwatchClass(
                    activeDrag.kind === "project"
                      ? activeDrag.project.color
                      : activeDrag.thread.projectColor,
                  ),
                )}
              />
              <span className="truncate text-sm font-semibold text-foreground">
                {activeDrag.kind === "project" ? activeDrag.project.title : activeDrag.thread.title}
              </span>
            </div>
            <div className="mt-1 text-2xs text-muted-foreground tabular-nums">
              {formatCompactNumber(
                activeDrag.kind === "project"
                  ? activeDrag.project.totalTokens
                  : activeDrag.thread.totalTokens,
              )}{" "}
              <T>tokens</T>
            </div>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
