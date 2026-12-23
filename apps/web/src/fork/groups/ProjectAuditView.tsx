import { Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ChevronRightIcon,
  FolderIcon,
  PauseCircleIcon,
  PlayIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
} from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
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
import { formatCompactNumber, formatSpendPair } from "./groupFormatting";
import {
  formatCacheHit,
  KANBAN_LANE_META,
  ModelComplianceChip,
  projectColorSwatchClass,
  WasteFlagBadge,
} from "./KanbanBoardView";
import type { KanbanProjectCard, KanbanSortKey } from "./projectWasteModel";

function SortableHeaderButton({
  label,
  sortKey,
  activeSort,
  alignRight = false,
  onSelectSort,
}: {
  readonly label: React.ReactNode;
  readonly sortKey: KanbanSortKey;
  readonly activeSort: KanbanSortKey;
  readonly alignRight?: boolean;
  readonly onSelectSort: (sort: KanbanSortKey) => void;
}) {
  const active = activeSort === sortKey;
  return (
    <button
      type="button"
      onClick={() => onSelectSort(sortKey)}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded py-0.5 text-left font-medium outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        alignRight && "ms-auto",
        active ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {label}
      {active ? (
        <ArrowDownIcon className="size-3 shrink-0" aria-hidden />
      ) : (
        <ArrowUpDownIcon className="size-3 shrink-0 opacity-60" aria-hidden />
      )}
    </button>
  );
}

export function ProjectAuditView({
  projects,
  sortBy,
  currencyMode,
  usdToIdrRate,
  minCacheHitPercent,
  modelFilter,
  hasActiveFilters,
  busyKey,
  onChangeSort,
  onClearFilters,
  onToggleModelFilter,
  onInspectProject,
  onEditPolicy,
  onPauseProject,
  onWakeProject,
}: {
  readonly projects: ReadonlyArray<KanbanProjectCard>;
  readonly sortBy: KanbanSortKey;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly minCacheHitPercent: number;
  readonly modelFilter: string | null;
  readonly hasActiveFilters: boolean;
  readonly busyKey: string | null;
  readonly onChangeSort: (sort: KanbanSortKey) => void;
  readonly onClearFilters: () => void;
  readonly onToggleModelFilter: (modelName: string) => void;
  readonly onInspectProject: (project: KanbanProjectCard) => void;
  readonly onEditPolicy: (project: KanbanProjectCard) => void;
  readonly onPauseProject: (project: KanbanProjectCard) => void;
  readonly onWakeProject: (project: KanbanProjectCard) => void;
}) {
  const gt = useGT();
  const messages = useMessages();

  if (projects.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed bg-muted/15 p-10 text-center">
        <FolderIcon className="size-8 text-muted-foreground/60" aria-hidden />
        <p className="text-sm font-medium text-foreground">
          {hasActiveFilters ? (
            <T>No projects match the active filters</T>
          ) : (
            <T>No projects to audit</T>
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

  return (
    <div className="overflow-hidden rounded-xl border bg-card/90">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>
              <SortableHeaderButton
                label={<T>Project</T>}
                sortKey="name"
                activeSort={sortBy}
                onSelectSort={onChangeSort}
              />
            </TableHead>
            <TableHead>
              <T>Lane</T>
            </TableHead>
            <TableHead>
              <SortableHeaderButton
                label={<T>Models Used</T>}
                sortKey="wrong_model"
                activeSort={sortBy}
                onSelectSort={onChangeSort}
              />
            </TableHead>
            <TableHead className="text-right">
              <SortableHeaderButton
                label={<T>Tokens</T>}
                sortKey="tokens"
                activeSort={sortBy}
                alignRight
                onSelectSort={onChangeSort}
              />
            </TableHead>
            <TableHead className="text-right">
              <T>Cache %</T>
            </TableHead>
            <TableHead className="text-right">
              <SortableHeaderButton
                label={<T>Tok / Run</T>}
                sortKey="tokens_per_run"
                activeSort={sortBy}
                alignRight
                onSelectSort={onChangeSort}
              />
            </TableHead>
            <TableHead className="text-right">
              <SortableHeaderButton
                label={<T>Spend</T>}
                sortKey="spend"
                activeSort={sortBy}
                alignRight
                onSelectSort={onChangeSort}
              />
            </TableHead>
            <TableHead>
              <SortableHeaderButton
                label={<T>Waste Flags</T>}
                sortKey="waste"
                activeSort={sortBy}
                onSelectSort={onChangeSort}
              />
            </TableHead>
            <TableHead className="text-right">
              <T>Actions</T>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {projects.map((project) => {
            const laneMeta = KANBAN_LANE_META[project.lane];
            const LaneIcon = laneMeta.icon;
            const totalSpend = formatSpendPair(
              project.totalEstimatedUsd,
              usdToIdrRate,
              currencyMode,
            );
            const subSpend = formatSpendPair(
              project.subscriptionEstimatedUsd,
              usdToIdrRate,
              currencyMode,
            );
            const apiSpend = formatSpendPair(project.apiCostUsd, usdToIdrRate, currencyMode);
            const hasShells = project.threads.some((t) => t.shell !== null);
            const isBusy = busyKey === `project:${project.key}` || busyKey === project.key;
            const lowCache =
              project.cacheHitPercent !== null && project.cacheHitPercent < minCacheHitPercent;
            const visibleModels = project.models.slice(0, 3);
            const extraModels = project.models.length - visibleModels.length;
            const visibleFlags = project.wasteFlags.slice(0, 2);
            const extraFlags = project.wasteFlags.length - visibleFlags.length;

            return (
              <TableRow key={project.key}>
                <TableCell>
                  <button
                    type="button"
                    onClick={() => onInspectProject(project)}
                    className="flex max-w-60 cursor-pointer flex-col items-start gap-0.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="flex w-full min-w-0 items-center gap-2">
                      <span
                        aria-hidden
                        className={cn(
                          "size-2.5 shrink-0 rounded-full",
                          projectColorSwatchClass(project.color),
                        )}
                      />
                      <span className="truncate font-semibold text-foreground hover:underline">
                        {project.title}
                      </span>
                    </span>
                    <span className="truncate text-2xs text-muted-foreground tabular-nums">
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
                      {project.groupLabels.length > 0
                        ? ` · ${project.groupLabels.slice(0, 2).join(", ")}`
                        : ""}
                    </span>
                  </button>
                </TableCell>
                <TableCell>
                  <Badge size="sm" variant={laneMeta.badgeVariant}>
                    <LaneIcon aria-hidden />
                    {messages(laneMeta.label)}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex max-w-56 flex-wrap items-center gap-1">
                    {visibleModels.length === 0 ? (
                      <span className="text-xs text-muted-foreground">-</span>
                    ) : (
                      visibleModels.map((model) => (
                        <ModelComplianceChip
                          key={`${model.provider}:${model.instanceId ?? ""}:${model.model}:${model.poolKey}:${model.compliance}`}
                          model={model}
                          isFiltered={modelFilter?.toLowerCase() === model.model.toLowerCase()}
                          onToggleFilter={onToggleModelFilter}
                        />
                      ))
                    )}
                    {extraModels > 0 ? (
                      <Badge size="sm" variant="outline">
                        +{extraModels}
                      </Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex flex-col items-end tabular-nums">
                    <span className="text-xs font-medium text-foreground">
                      {formatCompactNumber(project.totalTokens)}
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      <T>
                        <Var>{formatCompactNumber(project.uncachedTokens)}</Var> uncached
                      </T>
                    </span>
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <span
                    className={cn(
                      "text-xs font-medium tabular-nums",
                      lowCache ? "text-warning-foreground" : "text-foreground",
                    )}
                  >
                    {formatCacheHit(project.cacheHitPercent)}
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <span className="text-xs tabular-nums">
                    {project.avgTokensPerRun > 0
                      ? formatCompactNumber(project.avgTokensPerRun)
                      : "-"}
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex flex-col items-end tabular-nums">
                    <span className="text-xs font-semibold text-foreground">
                      {totalSpend.primary}
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      <T>
                        Sub <Var>{subSpend.primary}</Var> · API <Var>{apiSpend.primary}</Var>
                      </T>
                    </span>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex max-w-52 flex-wrap items-center gap-1">
                    {visibleFlags.length === 0 ? (
                      <span className="text-xs text-muted-foreground">-</span>
                    ) : (
                      visibleFlags.map((flag, idx) => (
                        <WasteFlagBadge key={`${flag.code}:${flag.model ?? idx}`} flag={flag} />
                      ))
                    )}
                    {extraFlags > 0 ? (
                      <Badge size="sm" variant="outline">
                        +{extraFlags}
                      </Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-1">
                    <Button size="xs" variant="ghost" onClick={() => onInspectProject(project)}>
                      <ChevronRightIcon />
                      <T>Inspect</T>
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
                    {project.isPaused ? (
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={isBusy || !hasShells}
                        aria-label={gt`Wake ${{ project: project.title }}`}
                        onClick={() => onWakeProject(project)}
                      >
                        <PlayIcon />
                      </Button>
                    ) : (
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={isBusy || !hasShells}
                        aria-label={gt`Pause ${{ project: project.title }}`}
                        onClick={() => onPauseProject(project)}
                      >
                        <PauseCircleIcon />
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
