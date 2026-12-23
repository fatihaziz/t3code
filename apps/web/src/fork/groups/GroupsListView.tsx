import { Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  LayersIcon,
  PauseCircleIcon,
  PlayIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import {
  formatAgentDuration,
  formatCompactNumber,
  formatResetCountdown,
  formatSpendPair,
  poolShortName,
} from "./groupFormatting";
import type { GroupViewItem } from "./groupMetricsViewModel";
import { quotaKindUnitLabel } from "./groupQuotaStore";
import { MiniRunsSparkbars, ModelMixBar } from "./GroupsCharts";
import { buildSnoozePresets, type SnoozeDurationChoice } from "./useGroupActions";

function GroupQuotaTrack({ group }: { readonly group: GroupViewItem }) {
  const gt = useGT();
  if (!group.rule || !group.quotaEvaluation) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="h-1.5 w-24 rounded-full bg-muted/60" />
        <span>
          <T>No cap set</T>
        </span>
      </div>
    );
  }
  const pct = Math.max(0, group.quotaEvaluation.percent);
  const clamped = Math.min(100, pct);
  const warnPos = Math.max(5, Math.min(98, group.rule.warnPercent));
  const fillClass =
    group.quotaEvaluation.status === "over"
      ? "bg-destructive"
      : group.quotaEvaluation.status === "warn"
        ? "bg-warning"
        : "bg-primary";

  return (
    <div className="flex min-w-36 flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
        <span className="font-medium text-foreground">
          <T>
            <Var>{Math.round(pct)}</Var>%{" "}
            <span className="ms-1 font-normal text-muted-foreground">
              of <Var>{group.rule.limit.toLocaleString()}</Var>{" "}
              <Var>{quotaKindUnitLabel(group.rule.kind)}</Var>
            </span>
          </T>
        </span>
      </div>
      <Tooltip>
        <TooltipTrigger
          render={<div className="relative h-2 w-full overflow-hidden rounded-full bg-muted/70" />}
        >
          <div
            className={cn("h-full rounded-full transition-[width] duration-300", fillClass)}
            style={{ width: `${clamped}%` }}
          />
          <span
            aria-hidden
            className="absolute top-0 bottom-0 w-px bg-foreground/50"
            style={{ left: `${warnPos}%` }}
          />
        </TooltipTrigger>
        <TooltipPopup>{gt`Warn threshold: ${{ percent: group.rule.warnPercent }}%`}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

function GroupRowCard({
  group,
  currencyMode,
  usdToIdrRate,
  busyKey,
  onInspect,
  onEditQuota,
  onPause,
  onSnooze,
  onWake,
}: {
  readonly group: GroupViewItem;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly busyKey: string | null;
  readonly onInspect: (group: GroupViewItem) => void;
  readonly onEditQuota: (group: GroupViewItem) => void;
  readonly onPause: (group: GroupViewItem) => void;
  readonly onSnooze: (group: GroupViewItem, choice: SnoozeDurationChoice) => void;
  readonly onWake: (group: GroupViewItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const spend = formatSpendPair(group.totalEstimatedUsd, usdToIdrRate, currencyMode);
  const subSpend = formatSpendPair(group.subscriptionEstimatedUsd, usdToIdrRate, currencyMode);
  const apiSpend = formatSpendPair(group.apiCostUsd, usdToIdrRate, currencyMode);
  const isBusy = busyKey === group.key;
  const hasShells = group.threads.some((t) => t.shell !== null);
  const presets = buildSnoozePresets(group.earliestPoolResetAt, messages);
  const extraModels = group.models.length > 1 ? group.models.length - 1 : 0;

  return (
    <div
      className={cn(
        "group relative grid grid-cols-1 gap-3 rounded-xl border bg-card/85 p-3.5 transition-colors hover:bg-accent/25 lg:grid-cols-[minmax(190px,1.2fr)_minmax(170px,1fr)_minmax(145px,0.9fr)_minmax(130px,0.75fr)_minmax(130px,0.75fr)_auto] lg:items-center",
        group.quotaEvaluation?.status === "over" && "border-destructive/40 bg-destructive/[0.03]",
        group.quotaEvaluation?.status === "warn" && "border-warning/35",
        group.isPaused && "opacity-75",
      )}
    >
      {/* Identity + live states */}
      <button
        type="button"
        onClick={() => onInspect(group)}
        className="flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div className="flex w-full min-w-0 items-center gap-2">
          <LayersIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-sm font-semibold text-foreground">{group.label}</span>
          {group.badge ? (
            <Badge
              size="sm"
              variant={
                group.badge.tone === "over"
                  ? "error"
                  : group.badge.tone === "warn"
                    ? "warning"
                    : group.badge.tone === "paused"
                      ? "secondary"
                      : "success"
              }
            >
              {group.badge.label}
            </Badge>
          ) : null}
          {group.priority === "high" ? (
            <Badge size="sm" variant="outline">
              <T>High</T>
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
          <span>
            <T>
              <Plural
                n={group.threadCount}
                one={
                  <>
                    <Var>{group.threadCount}</Var> thread
                  </>
                }
              >
                <Var>{group.threadCount}</Var> threads
              </Plural>
            </T>
          </span>
          {group.runningCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-info-foreground">
              <span className="size-1.5 rounded-full bg-info" />
              <T>
                <Var>{group.runningCount}</Var> running
              </T>
            </span>
          ) : null}
          {group.waitingCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-warning-foreground">
              <span className="size-1.5 rounded-full bg-warning" />
              <T>
                <Var>{group.waitingCount}</Var> waiting
              </T>
            </span>
          ) : null}
          {group.pausedCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <span className="size-1.5 rounded-full bg-muted-foreground" />
              <T>
                <Var>{group.pausedCount}</Var> paused
              </T>
            </span>
          ) : null}
        </div>
      </button>

      {/* Quota track */}
      <GroupQuotaTrack group={group} />

      {/* Models mix */}
      <div className="flex min-w-0 flex-col gap-1">
        <ModelMixBar models={group.models} />
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate">
            {group.models[0] ? (
              <>
                {group.models[0].model}
                {extraModels > 0 ? ` +${extraModels}` : ""}
              </>
            ) : (
              <T>No runs yet</T>
            )}
          </span>
          {group.topPoolKey ? (
            <span className="shrink-0 text-2xs font-medium text-foreground/75">
              {poolShortName(group.topPoolKey, messages)}
            </span>
          ) : null}
        </div>
      </div>

      {/* Runs 7d + Agent time */}
      <div className="flex items-center gap-3 tabular-nums">
        <MiniRunsSparkbars runs={group.completedRunsByDay} />
        <div className="flex flex-col text-xs">
          <span className="font-medium text-foreground">
            {formatAgentDuration(group.windowAgentTimeMs)}
          </span>
          <span className="text-muted-foreground">
            <T>
              <Plural
                n={group.completedRunsWindow}
                one={
                  <>
                    <Var>{group.completedRunsWindow}</Var> run
                  </>
                }
              >
                <Var>{group.completedRunsWindow}</Var> runs
              </Plural>
            </T>
          </span>
        </div>
      </div>

      {/* Spend pair */}
      <Tooltip>
        <TooltipTrigger
          render={<div className="flex flex-col items-start lg:items-end tabular-nums" />}
        >
          <span className="text-sm font-semibold text-foreground">{spend.primary}</span>
          <span className="text-xs text-muted-foreground">
            {group.apiCostUsd > 0 && group.subscriptionEstimatedUsd > 0 ? (
              <T>
                Sub <Var>{subSpend.primary}</Var> · API <Var>{apiSpend.primary}</Var>
              </T>
            ) : group.apiCostUsd > 0 ? (
              <T>
                API · <Var>{spend.secondary}</Var>
              </T>
            ) : (
              <T>
                <Var>{formatCompactNumber(group.totalTokens)}</Var> tok
              </T>
            )}
          </span>
        </TooltipTrigger>
        <TooltipPopup>
          {gt`Subscription share: ${{ sub: subSpend.primary }} · API metered: ${{ api: apiSpend.primary }} · Tokens: ${{ tokens: formatCompactNumber(group.totalTokens) }}`}
        </TooltipPopup>
      </Tooltip>

      {/* Inline controls (every control has an icon) */}
      <div className="flex items-center gap-1.5">
        {group.isPaused ? (
          <Button
            size="xs"
            variant="outline"
            disabled={isBusy || !hasShells}
            onClick={() => onWake(group)}
            title={gt`Wake all paused threads in this group`}
          >
            <PlayIcon />
            <T>Wake</T>
          </Button>
        ) : (
          <>
            <Button
              size="icon-xs"
              variant="outline"
              disabled={isBusy || !hasShells}
              onClick={() => onPause(group)}
              aria-label={gt`Pause ${{ group: group.label }}`}
              title={gt`Stop active turns and pause group`}
            >
              <PauseCircleIcon />
            </Button>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={isBusy || !hasShells}
                    aria-label={gt`Snooze ${{ group: group.label }}`}
                    title={gt`Snooze group`}
                  />
                }
              >
                <ClockIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                {presets.map((preset) => (
                  <MenuItem key={preset.label} onClick={() => onSnooze(group, preset)}>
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
          size="icon-xs"
          variant="ghost"
          onClick={() => onEditQuota(group)}
          aria-label={gt`Set quota for ${{ group: group.label }}`}
          title={gt`Edit quota cap`}
        >
          <SlidersHorizontalIcon />
        </Button>
        <Button size="xs" variant="ghost" onClick={() => onInspect(group)}>
          <ChevronRightIcon />
          <T>Details</T>
        </Button>
      </div>
    </div>
  );
}

export function GroupsListView({
  groups,
  ungrouped,
  currencyMode,
  usdToIdrRate,
  busyKey,
  onInspect,
  onEditQuota,
  onPause,
  onSnooze,
  onWake,
}: {
  readonly groups: ReadonlyArray<GroupViewItem>;
  readonly ungrouped: GroupViewItem | null;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly busyKey: string | null;
  readonly onInspect: (group: GroupViewItem) => void;
  readonly onEditQuota: (group: GroupViewItem) => void;
  readonly onPause: (group: GroupViewItem) => void;
  readonly onSnooze: (group: GroupViewItem, choice: SnoozeDurationChoice) => void;
  readonly onWake: (group: GroupViewItem) => void;
}) {
  const [showUngrouped, setShowUngrouped] = useState(true);

  return (
    <div className="flex flex-col gap-2.5">
      {groups.length > 0 ? (
        <div className="hidden grid-cols-[minmax(190px,1.2fr)_minmax(170px,1fr)_minmax(145px,0.9fr)_minmax(130px,0.75fr)_minmax(130px,0.75fr)_auto] gap-3 px-3.5 text-2xs font-medium uppercase tracking-wider text-muted-foreground lg:grid">
          <span>
            <T>Group</T>
          </span>
          <span>
            <T>Quota</T>
          </span>
          <span>
            <T>Models</T>
          </span>
          <span>
            <T>7d Runs · Time</T>
          </span>
          <span className="text-right">
            <T>Spend</T>
          </span>
          <span className="w-[164px] text-right">
            <T>Actions</T>
          </span>
        </div>
      ) : null}

      {groups.map((group) => (
        <GroupRowCard
          key={group.key}
          group={group}
          currencyMode={currencyMode}
          usdToIdrRate={usdToIdrRate}
          busyKey={busyKey}
          onInspect={onInspect}
          onEditQuota={onEditQuota}
          onPause={onPause}
          onSnooze={onSnooze}
          onWake={onWake}
        />
      ))}

      {ungrouped && ungrouped.threadCount > 0 ? (
        <div className="mt-2 flex flex-col gap-2 rounded-xl border border-dashed border-border/80 bg-muted/20 p-2.5">
          <button
            type="button"
            onClick={() => setShowUngrouped((prev) => !prev)}
            className="flex items-center justify-between gap-2 px-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              {showUngrouped ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
              <T>
                Ungrouped threads (<Var>{ungrouped.threadCount}</Var>) · included in totals
              </T>
            </span>
            <span className="tabular-nums">
              {formatSpendPair(ungrouped.totalEstimatedUsd, usdToIdrRate, currencyMode).primary}
            </span>
          </button>
          {showUngrouped ? (
            <GroupRowCard
              group={ungrouped}
              currencyMode={currencyMode}
              usdToIdrRate={usdToIdrRate}
              busyKey={busyKey}
              onInspect={onInspect}
              onEditQuota={onEditQuota}
              onPause={onPause}
              onSnooze={onSnooze}
              onWake={onWake}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
