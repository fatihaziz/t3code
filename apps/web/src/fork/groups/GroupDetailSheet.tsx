import { useRouter } from "@tanstack/react-router";
import { msg, Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ClockIcon,
  LayersIcon,
  PauseCircleIcon,
  PlayIcon,
  SearchIcon,
  SlidersHorizontalIcon,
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
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn } from "../../lib/utils";
import {
  formatAgentDuration,
  formatCompactNumber,
  formatResetCountdown,
  formatSpendPair,
  modelChipColor,
  poolShortName,
} from "./groupFormatting";
import type { GroupThreadViewItem, GroupViewItem } from "./groupMetricsViewModel";
import { quotaKindUnitLabel } from "./groupQuotaStore";
import { ModelMixBar } from "./GroupsCharts";
import { buildSnoozePresets, type SnoozeDurationChoice } from "./useGroupActions";

type ThreadStatusFilter = "all" | GroupThreadViewItem["status"];
type ThreadSortKey = "spend" | "tokens" | "time" | "title";

const STATUS_BADGE_META: Record<
  GroupThreadViewItem["status"],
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

const STATUS_FILTER_OPTIONS: ReadonlyArray<{
  readonly id: ThreadStatusFilter;
  readonly label: string;
}> = [
  { id: "all", label: msg("All") },
  { id: "running", label: msg("Running") },
  { id: "waiting", label: msg("Waiting") },
  { id: "paused", label: msg("Paused") },
  { id: "settled", label: msg("Settled") },
];

const SORT_OPTIONS: ReadonlyArray<{ readonly id: ThreadSortKey; readonly label: string }> = [
  { id: "spend", label: msg("Spend") },
  { id: "tokens", label: msg("Tokens") },
  { id: "time", label: msg("Agent time") },
  { id: "title", label: msg("Name") },
];

export function GroupDetailSheet({
  group,
  currencyMode,
  usdToIdrRate,
  busyKey,
  onClose,
  onEditQuota,
  onPauseGroup,
  onSnoozeGroup,
  onWakeGroup,
  onSettleGroup,
  onPauseThread,
  onSnoozeThread,
  onWakeThread,
  onSettleThread,
}: {
  readonly group: GroupViewItem | null;
  readonly currencyMode: "idr" | "usd";
  readonly usdToIdrRate: number;
  readonly busyKey: string | null;
  readonly onClose: () => void;
  readonly onEditQuota: (group: GroupViewItem) => void;
  readonly onPauseGroup: (group: GroupViewItem) => void;
  readonly onSnoozeGroup: (group: GroupViewItem, choice: SnoozeDurationChoice) => void;
  readonly onWakeGroup: (group: GroupViewItem) => void;
  readonly onSettleGroup: (group: GroupViewItem) => void;
  readonly onPauseThread: (thread: GroupThreadViewItem) => void;
  readonly onSnoozeThread: (thread: GroupThreadViewItem, choice: SnoozeDurationChoice) => void;
  readonly onWakeThread: (thread: GroupThreadViewItem) => void;
  readonly onSettleThread: (thread: GroupThreadViewItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ThreadStatusFilter>("all");
  const [sortBy, setSortBy] = useState<ThreadSortKey>("spend");

  const q = search.trim().toLowerCase();
  const filteredThreads = !group
    ? []
    : group.threads
        .filter((t) => {
          if (statusFilter !== "all" && t.status !== statusFilter) return false;
          if (!q) return true;
          return (
            t.title.toLowerCase().includes(q) ||
            t.models.some((m) => m.model.toLowerCase().includes(q))
          );
        })
        .toSorted((a, b) => {
          switch (sortBy) {
            case "spend":
              return b.totalEstimatedUsd - a.totalEstimatedUsd;
            case "tokens":
              return b.totalTokens - a.totalTokens;
            case "time":
              return b.windowAgentTimeMs - a.windowAgentTimeMs;
            case "title":
              return a.title.localeCompare(b.title);
          }
        });

  const presets = buildSnoozePresets(group?.earliestPoolResetAt ?? null, messages);
  const spend = group ? formatSpendPair(group.totalEstimatedUsd, usdToIdrRate, currencyMode) : null;
  const subSpend = group
    ? formatSpendPair(group.subscriptionEstimatedUsd, usdToIdrRate, currencyMode)
    : null;
  const apiSpend = group ? formatSpendPair(group.apiCostUsd, usdToIdrRate, currencyMode) : null;

  return (
    <Sheet open={group !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetPopup side="right" className="max-w-3xl" showCloseButton={false}>
        {group && spend && subSpend && apiSpend ? (
          <div className="flex h-full min-h-0 flex-col">
            <div className="border-b">
              <SheetHeader>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <LayersIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <SheetTitle>
                        <span className="truncate text-lg">{group.label}</span>
                      </SheetTitle>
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
                    </div>
                    <p className="text-xs text-muted-foreground tabular-nums">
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
                        </Plural>{" "}
                        · <Var>{group.completedRunsWindow}</Var> runs ·{" "}
                        <Var>{formatAgentDuration(group.windowAgentTimeMs)}</Var> agent time ·{" "}
                        <Var>{formatCompactNumber(group.totalTokens)}</Var> tokens
                      </T>
                    </p>
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={onClose}
                    aria-label={gt`Close group detail`}
                  >
                    <XIcon />
                  </Button>
                </div>

                {/* Group actions bar */}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {group.isPaused ? (
                    <Button
                      size="xs"
                      disabled={busyKey === group.key}
                      onClick={() => onWakeGroup(group)}
                    >
                      <PlayIcon />
                      <T>Wake group</T>
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyKey === group.key}
                        onClick={() => onPauseGroup(group)}
                      >
                        <PauseCircleIcon />
                        <T>Pause group</T>
                      </Button>
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button size="xs" variant="outline" disabled={busyKey === group.key} />
                          }
                        >
                          <ClockIcon />
                          <T>Snooze group</T>
                        </MenuTrigger>
                        <MenuPopup align="start">
                          {presets.map((preset) => (
                            <MenuItem
                              key={preset.label}
                              onClick={() => onSnoozeGroup(group, preset)}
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
                    disabled={busyKey === group.key}
                    onClick={() => onSettleGroup(group)}
                  >
                    <CheckCircle2Icon />
                    <T>Settle group</T>
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => onEditQuota(group)}>
                    <SlidersHorizontalIcon />
                    {group.rule ? <T>Edit quota</T> : <T>Set quota</T>}
                  </Button>
                </div>
              </SheetHeader>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-5 p-5">
                {/* Summary metrics */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>Total Spend</T>
                    </span>
                    <div className="mt-1 text-base font-semibold tabular-nums">{spend.primary}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {spend.secondary}
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>Sub Share</T>
                    </span>
                    <div className="mt-1 text-base font-semibold tabular-nums">
                      {subSpend.primary}
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {group.subscriptionShares
                        .map((s) =>
                          s.percentOfPool !== null
                            ? `${poolShortName(s.poolKey, messages)} ${s.percentOfPool.toFixed(1)}%`
                            : null,
                        )
                        .filter(Boolean)
                        .join(" · ") || <T>No pool usage</T>}
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>API Metered</T>
                    </span>
                    <div className="mt-1 text-base font-semibold tabular-nums">
                      {apiSpend.primary}
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {group.apiCostUsd > 0 ? apiSpend.secondary : <T>Zero metered spend</T>}
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                      <T>Quota Cap</T>
                    </span>
                    <div className="mt-1 text-base font-semibold tabular-nums">
                      {group.quotaEvaluation ? (
                        `${Math.round(group.quotaEvaluation.percent)}%`
                      ) : (
                        <T>Unset</T>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {group.rule ? (
                        `${group.rule.limit.toLocaleString()} ${quotaKindUnitLabel(group.rule.kind)}`
                      ) : (
                        <T>Click Set quota</T>
                      )}
                    </div>
                  </div>
                </div>

                {/* Model breakdown */}
                <section className="flex flex-col gap-2">
                  <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    <T>Models Used</T>
                  </h3>
                  <ModelMixBar models={group.models} className="h-2.5" />
                  {group.models.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No model runs in this window.</T>
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {group.models.map((m) => (
                        <span
                          key={`${m.provider}:${m.instanceId ?? ""}:${m.model}:${m.poolKey}`}
                          className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs tabular-nums"
                        >
                          <span
                            className="size-2 rounded-full"
                            style={{ backgroundColor: modelChipColor(m.model, m.poolKey) }}
                          />
                          <span className="font-mono">{m.model}</span>
                          <span className="text-muted-foreground">
                            {m.runs}r ·{" "}
                            {formatCompactNumber(
                              m.inputTokens + m.cachedTokens + m.outputTokens + m.reasoningTokens,
                            )}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                </section>

                {/* Per-thread audit table */}
                <section className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      <T>
                        Threads (<Var>{filteredThreads.length}</Var> of{" "}
                        <Var>{group.threads.length}</Var>)
                      </T>
                    </h3>
                    <div className="flex flex-wrap items-center gap-2">
                      <InputGroup className="w-44">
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
                      <div className="flex items-center rounded-md border bg-muted/40 p-0.5 text-xs">
                        {STATUS_FILTER_OPTIONS.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => setStatusFilter(st.id)}
                            className={cn(
                              "rounded px-2 py-0.5 transition-colors",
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

                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span>
                      <T>Sort:</T>
                    </span>
                    {SORT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSortBy(opt.id)}
                        className={cn(
                          "rounded px-1.5 py-0.5",
                          sortBy === opt.id
                            ? "bg-accent font-medium text-foreground"
                            : "hover:text-foreground",
                        )}
                      >
                        {messages(opt.label)}
                      </button>
                    ))}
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
                            <TableHead className="text-right">
                              <T>Tokens</T>
                            </TableHead>
                            <TableHead className="text-right">
                              <T>Time</T>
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
                          {filteredThreads.map((t) => {
                            const statusMeta = STATUS_BADGE_META[t.status];
                            const tSpend = formatSpendPair(
                              t.totalEstimatedUsd,
                              usdToIdrRate,
                              currencyMode,
                            );
                            return (
                              <TableRow key={t.key}>
                                <TableCell className="max-w-52">
                                  <div className="flex flex-col">
                                    <span className="truncate font-medium text-foreground">
                                      {t.title}
                                    </span>
                                    {t.models.length > 0 ? (
                                      <span className="truncate font-mono text-2xs text-muted-foreground">
                                        {t.models.map((m) => m.model).join(", ")}
                                      </span>
                                    ) : null}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <Badge size="sm" variant={statusMeta.variant}>
                                    {messages(statusMeta.label)}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span className="tabular-nums">
                                    {formatCompactNumber(t.totalTokens)}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span className="tabular-nums">
                                    {formatAgentDuration(t.windowAgentTimeMs)}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <span className="font-medium tabular-nums">{tSpend.primary}</span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="inline-flex items-center gap-1">
                                    {t.environmentId ? (
                                      <Button
                                        size="icon-xs"
                                        variant="ghost"
                                        aria-label={gt`Open ${{ title: t.title }}`}
                                        title={gt`Open thread`}
                                        onClick={() => {
                                          onClose();
                                          void router.navigate({
                                            to: "/$environmentId/$threadId",
                                            params: buildThreadRouteParams({
                                              environmentId: t.environmentId!,
                                              threadId: t.threadId as never,
                                            }),
                                          });
                                        }}
                                      >
                                        <ArrowUpRightIcon />
                                      </Button>
                                    ) : null}
                                    {t.shell ? (
                                      t.status === "paused" ? (
                                        <Button
                                          size="icon-xs"
                                          variant="ghost"
                                          aria-label={gt`Wake ${{ title: t.title }}`}
                                          title={gt`Wake thread`}
                                          disabled={busyKey === t.key}
                                          onClick={() => onWakeThread(t)}
                                        >
                                          <PlayIcon />
                                        </Button>
                                      ) : (
                                        <>
                                          <Button
                                            size="icon-xs"
                                            variant="ghost"
                                            aria-label={gt`Pause ${{ title: t.title }}`}
                                            title={gt`Pause thread`}
                                            disabled={busyKey === t.key}
                                            onClick={() => onPauseThread(t)}
                                          >
                                            <PauseCircleIcon />
                                          </Button>
                                          <Menu>
                                            <MenuTrigger
                                              render={
                                                <Button
                                                  size="icon-xs"
                                                  variant="ghost"
                                                  aria-label={gt`Snooze ${{ title: t.title }}`}
                                                  title={gt`Snooze thread`}
                                                  disabled={busyKey === t.key}
                                                />
                                              }
                                            >
                                              <ClockIcon />
                                            </MenuTrigger>
                                            <MenuPopup align="end">
                                              {presets.map((preset) => (
                                                <MenuItem
                                                  key={preset.label}
                                                  onClick={() => onSnoozeThread(t, preset)}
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
                                            aria-label={gt`Settle ${{ title: t.title }}`}
                                            title={gt`Settle thread`}
                                            disabled={busyKey === t.key}
                                            onClick={() => onSettleThread(t)}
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
