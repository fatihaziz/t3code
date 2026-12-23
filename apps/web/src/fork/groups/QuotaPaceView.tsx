import { T, useMessages, Var } from "gt-react";
import { ActivityIcon, ClockIcon, GaugeIcon, LayersIcon, PauseCircleIcon } from "lucide-react";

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
import { cn } from "../../lib/utils";
import {
  formatAgentDuration,
  formatCompactNumber,
  formatPaceMultiplier,
  formatPoolPercent,
  formatRelativeHours,
  formatResetCountdown,
  formatSpendPair,
  poolShortName,
  poolToneColor,
} from "./groupFormatting";
import type { AttributionRow, GroupViewItem, PoolViewItem } from "./groupMetricsViewModel";
import { PoolBurn6hChart } from "./GroupsCharts";

export function QuotaPaceView({
  pools,
  attribution,
  groupsByKey,
  currencyMode,
  usdToIdrRate,
  busyKey,
  onInspectGroup,
  onPauseGroup,
}: {
  readonly pools: ReadonlyArray<PoolViewItem>;
  readonly attribution: ReadonlyArray<AttributionRow>;
  readonly groupsByKey: ReadonlyMap<string, GroupViewItem>;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly busyKey: string | null;
  readonly onInspectGroup: (group: GroupViewItem) => void;
  readonly onPauseGroup: (group: GroupViewItem) => void;
}) {
  const messages = useMessages();

  return (
    <div className="flex flex-col gap-6">
      {/* Pool runway cards */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <GaugeIcon className="size-3.5" aria-hidden />
          <T>Active Quota Pools (6-hour burn vs hourly budget)</T>
        </div>
        {pools.length === 0 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            <T>
              No live quota pools reported yet. Connect a provider with usage limits to track
              runway.
            </T>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {pools.map((pool) => (
              <div
                key={pool.key}
                className={cn(
                  "flex flex-col gap-3 rounded-xl border bg-card/90 p-4",
                  pool.willExhaustBeforeReset && "border-destructive/40",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: poolToneColor(pool.poolKey) }}
                      />
                      <span className="truncate text-sm font-semibold text-foreground">
                        {pool.label}
                      </span>
                      {pool.stale ? (
                        <Badge size="sm" variant="secondary">
                          <T>Stale</T>
                        </Badge>
                      ) : null}
                    </div>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                      <ClockIcon className="size-3" aria-hidden />
                      <T>
                        <Var>{formatResetCountdown(pool.resetsAt, undefined, messages)}</Var> ·{" "}
                        <Var>{formatPoolPercent(pool.remainingPercent)}</Var> left
                      </T>
                    </span>
                  </div>
                  <Badge
                    size="sm"
                    variant={
                      pool.willExhaustBeforeReset
                        ? "error"
                        : pool.paceMultiplier !== null && pool.paceMultiplier > 1.15
                          ? "warning"
                          : "success"
                    }
                  >
                    {pool.willExhaustBeforeReset ? (
                      <T>
                        Empty in <Var>{formatRelativeHours(pool.hoursUntilEmpty, messages)}</Var>
                      </T>
                    ) : (
                      <T>
                        Pace <Var>{formatPaceMultiplier(pool.paceMultiplier)}</Var>
                      </T>
                    )}
                  </Badge>
                </div>

                <PoolBurn6hChart
                  poolKey={pool.poolKey}
                  buckets={pool.hourlyBurn6h}
                  budgetPerHour={pool.budgetPerHour}
                  paceMultiplier={pool.paceMultiplier}
                />

                <div className="grid grid-cols-3 gap-2 border-t pt-2.5 text-xs tabular-nums">
                  <div className="flex flex-col">
                    <span className="text-muted-foreground">
                      <T>Avg burn/h</T>
                    </span>
                    <span className="font-medium text-foreground">
                      {pool.burnPerHour !== null ? `${pool.burnPerHour.toFixed(2)}%` : "-"}
                    </span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-muted-foreground">
                      <T>Budget/h</T>
                    </span>
                    <span className="font-medium text-foreground">
                      {pool.budgetPerHour !== null ? `${pool.budgetPerHour.toFixed(2)}%` : "-"}
                    </span>
                  </div>
                  <div className="flex flex-col text-right">
                    <span className="text-muted-foreground">
                      <T>Empty in</T>
                    </span>
                    <span className="font-medium text-foreground">
                      {formatRelativeHours(pool.hoursUntilEmpty, messages)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Ranked attribution table */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <ActivityIcon className="size-3.5" aria-hidden />
          <T>Ranked Burn & Spend Attribution (Group · Pool · Model)</T>
        </div>
        {attribution.length === 0 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            <T>No model runs recorded in this window.</T>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card/90">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <T>Group</T>
                  </TableHead>
                  <TableHead>
                    <T>Pool</T>
                  </TableHead>
                  <TableHead>
                    <T>Model</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>Runs</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>Tokens</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>Agent Time</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>Pool Share</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>API Cost</T>
                  </TableHead>
                  <TableHead className="text-right">
                    <T>Actions</T>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {attribution.map((row) => {
                  const group = groupsByKey.get(row.groupId ?? "__ungrouped__");
                  const apiSpend = formatSpendPair(row.apiCostUsd, usdToIdrRate, currencyMode);
                  return (
                    <TableRow key={row.key}>
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => group && onInspectGroup(group)}
                          className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline"
                        >
                          <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden />
                          {row.groupLabel}
                        </button>
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <span
                            className="size-2 rounded-full"
                            style={{ backgroundColor: poolToneColor(row.poolKey) }}
                          />
                          {poolShortName(row.poolKey, messages)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="block max-w-52 truncate font-mono text-xs">
                          {row.model}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className="tabular-nums">{row.runs}</span>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className="tabular-nums">{formatCompactNumber(row.totalTokens)}</span>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className="tabular-nums">{formatAgentDuration(row.agentTimeMs)}</span>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className="tabular-nums">
                          {row.shareOfPoolPercent !== null
                            ? `${row.shareOfPoolPercent.toFixed(1)}%`
                            : "-"}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className="font-medium tabular-nums">
                          {row.apiCostUsd > 0 ? apiSpend.primary : "-"}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        {group && !group.isPaused ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busyKey === group.key}
                            onClick={() => onPauseGroup(group)}
                          >
                            <PauseCircleIcon />
                            <T>Pause</T>
                          </Button>
                        ) : (
                          <Badge size="sm" variant="secondary">
                            <T>Paused</T>
                          </Badge>
                        )}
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
  );
}
