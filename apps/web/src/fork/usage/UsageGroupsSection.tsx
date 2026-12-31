import { useAtomValue } from "@effect/atom-react";
import { AuthDiagnosticsReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadGroupPath, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadGroupPauseMode,
  ThreadGroupPolicy,
  TimestampFormat,
  UsageCatchResetSettings,
} from "@t3tools/contracts/settings";
import type { GroupSpendEntry, ThreadSpend } from "@t3tools/contracts/usage";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  canonicalThreadGroupForest,
  threadGroupAllMembers,
  type CanonicalThreadGroup,
} from "@t3tools/client-runtime/state/thread-groups";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  canSnooze,
  effectiveSnoozed,
  snoozeWakeLabel,
} from "@t3tools/client-runtime/state/thread-settled";
import { isGroupPauseActive, resolveEffectiveGroupPolicy } from "@t3tools/shared/groupPolicy";
import { reconcileRoundedPercentages } from "@t3tools/shared/limitCatchReset";
import { foldSearchText } from "@t3tools/shared/path";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import * as Atom from "effect/reactivity/Atom";
import { msg, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  AlertCircleIcon,
  ArrowDownAZIcon,
  ArrowUpDownIcon,
  BellIcon,
  BellOffIcon,
  CalendarDaysIcon,
  CalendarRangeIcon,
  ChevronDownIcon,
  ClockIcon,
  FlameIcon,
  FolderIcon,
  GaugeIcon,
  InfinityIcon,
  LayersIcon,
  LockIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  RouteIcon,
  SearchIcon,
  ShieldCheckIcon,
  TimerIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  pickSnoozePreset,
  resolveSnoozePresets,
  type SnoozePreset,
} from "~/components/Sidebar.snooze";
import { ThreadGroupPolicyDialog } from "~/components/ThreadGroupPolicyDialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { formatRate } from "~/components/usage/UsageLimitChart";
import {
  UsageShareLegend,
  UsageShareTrack,
  type ShareSegment,
} from "~/components/usage/UsageShareBar";
import { useLimitUsage } from "~/components/usage/useLimitUsage";
import { useClientSettings, usePrimarySettings } from "~/hooks/useSettings";
import { useLimitHistory } from "~/state/limitHistory";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import {
  environmentSession,
  readEnvironmentScope,
  sessionHasScope,
  useEnvironmentScope,
} from "~/state/session";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { threadTriagePermitted, useOrchestrationCommand } from "~/state/use-orchestration-command";
import { formatShortTimestamp } from "~/timestampFormat";
import {
  buildCatchResetSnapshot,
  summarizeGroupPeriod,
  WorkdayFloorBar,
  type CatchResetPoolSummary,
} from "./CatchResetHud";

type GroupSpendWindowKey = "today" | "threeDays" | "sevenDays" | "total";
type GroupFilter = "all" | "burning" | "paused" | "snoozed";
type GroupSort = "burn" | "active" | "name";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_LEGEND_GROUPS = 5;

const BURN_SHARE_COLORS = [
  "#8b7cf6",
  "#0ea5e9",
  "#f59e0b",
  "#10b981",
  "#f43f5e",
  "#64748b",
] as const;

const RUPIAH = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

const WINDOW_OPTIONS: readonly {
  readonly key: GroupSpendWindowKey;
  readonly label: string;
  readonly icon: typeof ClockIcon;
}[] = [
  { key: "today", label: msg("24h"), icon: ClockIcon },
  { key: "threeDays", label: msg("3d"), icon: CalendarDaysIcon },
  { key: "sevenDays", label: msg("7d"), icon: CalendarRangeIcon },
  { key: "total", label: msg("All"), icon: InfinityIcon },
];

const FILTER_OPTIONS: readonly {
  readonly value: GroupFilter;
  readonly label: string;
  readonly icon: typeof LayersIcon;
}[] = [
  { value: "all", label: msg("All"), icon: LayersIcon },
  { value: "burning", label: msg("Burning"), icon: FlameIcon },
  { value: "paused", label: msg("Paused"), icon: PauseCircleIcon },
  { value: "snoozed", label: msg("Snoozed"), icon: BellOffIcon },
];

const SORT_OPTIONS: readonly {
  readonly value: GroupSort;
  readonly label: string;
  readonly icon: typeof FlameIcon;
}[] = [
  { value: "burn", label: msg("Burn share"), icon: FlameIcon },
  { value: "active", label: msg("Active threads"), icon: ActivityIcon },
  { value: "name", label: msg("Name"), icon: ArrowDownAZIcon },
];

export interface EnvironmentGroupSnapshot {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly canWriteSettings: boolean;
  readonly policies: Readonly<Record<string, ThreadGroupPolicy | undefined>>;
  readonly catchResetSettings: UsageCatchResetSettings | undefined;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly groups: ReadonlyArray<{
    readonly canonical: CanonicalThreadGroup;
    readonly members: ReadonlyArray<EnvironmentThreadShell>;
    readonly threadIds: ReadonlyArray<ThreadId>;
  }>;
}

export interface EnvironmentSpendState {
  readonly entries: readonly GroupSpendEntry[];
  readonly allowed: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
}

export interface GroupRowModel {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly canWriteSettings: boolean;
  readonly canonical: CanonicalThreadGroup;
  readonly members: ReadonlyArray<EnvironmentThreadShell>;
  readonly allEnvThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly directPolicy: ThreadGroupPolicy | null;
  readonly parentPolicy: ThreadGroupPolicy | null;
  readonly pausedMode: ThreadGroupPauseMode | null;
  readonly pausedUntil: string | null;
  readonly pausedByGroupId: string | null;
  readonly pausedByGroupName: string | null;
  readonly isPauseInherited: boolean;
  readonly hasCustomPolicy: boolean;
  readonly isOverride: boolean;
  readonly autoRoutingDefault: boolean;
  readonly workingCount: number;
  readonly needsYouCount: number;
  readonly totalCount: number;
  readonly snoozedCount: number;
  readonly allNonSettledSnoozed: boolean;
  readonly earliestWakeAt: string | null;
  readonly snoozedMembers: ReadonlyArray<EnvironmentThreadShell>;
  readonly snoozableMembers: ReadonlyArray<EnvironmentThreadShell>;
  readonly percent: number;
  readonly idr: number | null;
  readonly partial: boolean;
  readonly reconciledSharePct: number;
  readonly barColor: string | null;
}

function serializeEnvSelection(ids: ReadonlySet<EnvironmentId> | null): string {
  if (ids === null) return "";
  return JSON.stringify([...ids].toSorted());
}

const groupsEnvironmentSnapshotsAtom = Atom.family((selectionKey: string) =>
  Atom.make((get): readonly EnvironmentGroupSnapshot[] => {
    const selectedIds =
      selectionKey === "" ? null : new Set(JSON.parse(selectionKey) as EnvironmentId[]);
    const presentations = get(environmentPresentations.presentationsAtom);
    const allShells = get(environmentThreadShells.threadShellsAtom);
    const snapshots: EnvironmentGroupSnapshot[] = [];

    for (const [environmentId, presentation] of presentations) {
      if (selectedIds !== null && !selectedIds.has(environmentId)) continue;
      const settings = get(serverEnvironment.settingsValueAtom(environmentId));
      const sessionResult = get(environmentSession.sessionStateAtom(environmentId));
      const canWriteSettings = sessionHasScope(sessionResult, AuthSettingsWriteScope);
      const envThreads = allShells.filter(
        (thread) =>
          thread.environmentId === environmentId &&
          thread.archivedAt === null &&
          thread.deletedAt === null,
      );
      const forest = canonicalThreadGroupForest(envThreads);
      const groups = [...forest.values()].map((canonical) => {
        const members = threadGroupAllMembers(envThreads, canonical.id);
        return {
          canonical,
          members,
          threadIds: members.map((thread) => thread.id),
        };
      });
      snapshots.push({
        environmentId,
        label: presentation.entry.target.label,
        canWriteSettings,
        policies: settings?.threadGroupPolicies ?? {},
        catchResetSettings: settings?.usageCatchResetSettings,
        threads: envThreads,
        groups,
      });
    }
    return snapshots;
  }).pipe(Atom.withLabel(`usage-groups:snapshots:${selectionKey}`)),
);

function resolveLocalTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function buildUpdatedGroupPolicy(
  existing: ThreadGroupPolicy | undefined,
  pausedMode: ThreadGroupPauseMode | null,
  pausedUntil: string | null,
): ThreadGroupPolicy {
  return {
    mode: existing?.mode ?? "inherit",
    modelRules: existing?.modelRules ?? {},
    effortCeiling: existing?.effortCeiling ?? null,
    autoRoutingDefault: existing?.autoRoutingDefault ?? false,
    defaultModelSelection: existing?.defaultModelSelection ?? null,
    pausedMode,
    pausedUntil,
  };
}

function threadNeedsYou(thread: EnvironmentThreadShell): boolean {
  return (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    (thread.pendingGuestMessageCount ?? 0) > 0
  );
}

function formatResetClock(
  epochMs: number,
  timeZone: string | null,
  format: TimestampFormat,
): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      ...(timeZone ? { timeZone } : {}),
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      ...(format === "locale" ? {} : { hour12: format === "12-hour" }),
    }).format(epochMs);
  } catch {
    return formatShortTimestamp(new Date(epochMs).toISOString(), format);
  }
}

function formatUntilTime(iso: string, format: TimestampFormat): string {
  return formatShortTimestamp(iso, format);
}

function EnvironmentGroupSpendBridge({
  environmentId,
  groups,
  timeZone,
  refreshNonce,
  onUpdate,
  onRegisterRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly groups: EnvironmentGroupSnapshot["groups"];
  readonly timeZone: string;
  readonly refreshNonce: number;
  readonly onUpdate: (environmentId: EnvironmentId, state: EnvironmentSpendState) => void;
  readonly onRegisterRefresh: (environmentId: EnvironmentId, fn: (() => void) | null) => void;
}) {
  const messages = useMessages();
  const allowed = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const queryInput =
    allowed && groups.length > 0
      ? serverEnvironment.groupSpend({
          environmentId,
          input: {
            timeZone,
            groups: groups.map((entry) => ({
              groupId: ThreadGroupId.make(entry.canonical.id),
              threadIds: entry.threadIds,
            })),
          },
        })
      : null;

  const query = useEnvironmentQuery(queryInput, messages);
  const refreshRef = useRef(query.refresh);
  const lastNonceRef = useRef(refreshNonce);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest query.refresh callback accessible to the parent handle and nonce effect without re-registering
  useEffect(() => {
    refreshRef.current = query.refresh;
  }, [query.refresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards per-environment groupSpend query state to the multi-environment parent view
  useEffect(() => {
    onUpdate(environmentId, {
      entries: query.data?.entries ?? [],
      allowed,
      isPending: allowed && groups.length > 0 && query.data === null && query.error === null,
      error: query.error,
    });
  }, [allowed, environmentId, groups.length, onUpdate, query.data, query.error]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this environment's refresh handle for parent Retry and toolbar Refresh actions
  useEffect(() => {
    onRegisterRefresh(environmentId, () => refreshRef.current());
    return () => onRegisterRefresh(environmentId, null);
  }, [environmentId, onRegisterRefresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-runs groupSpend query when the modal Refresh button increments refreshNonce
  useEffect(() => {
    if (refreshNonce === lastNonceRef.current) return;
    lastNonceRef.current = refreshNonce;
    if (allowed && groups.length > 0) refreshRef.current();
  }, [allowed, groups.length, refreshNonce]);

  return null;
}

function PoolSummaryMeta({
  summary,
  now,
}: {
  readonly summary: CatchResetPoolSummary;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const emptyAt = summary.forecast.emptyAt;
  const runsOutLabel =
    emptyAt !== null
      ? emptyAt > now
        ? formatDuration(emptyAt - now, m)
        : gt`Now`
      : gt`Lasts past reset`;
  const nextResetLabel =
    summary.resetsAtMs !== null
      ? summary.resetsAtMs > now
        ? formatDuration(summary.resetsAtMs - now, m)
        : gt`Now`
      : gt`Unavailable`;

  return (
    <dl className="grid grid-cols-3 gap-3 border-b border-border/60 py-2.5 text-xs tabular-nums">
      <div className="min-w-0">
        <dt className="text-2xs text-muted-foreground">{gt`Runs out`}</dt>
        <dd className="truncate font-medium text-foreground">{runsOutLabel}</dd>
      </div>
      <div className="min-w-0">
        <dt className="text-2xs text-muted-foreground">{gt`Next reset`}</dt>
        <dd className="truncate font-medium text-foreground">{nextResetLabel}</dd>
      </div>
      <div className="min-w-0">
        <dt className="text-2xs text-muted-foreground">{gt`Burn rate`}</dt>
        <dd className="truncate font-medium text-foreground">
          {formatRate(summary.burnPerHourPct, "en-US")}%/h
        </dd>
      </div>
    </dl>
  );
}

function GroupStatusBadges({
  row,
  nowIso,
  timestampFormat,
}: {
  readonly row: GroupRowModel;
  readonly nowIso: string;
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const m = useMessages();
  const hasAny =
    row.pausedMode !== null ||
    row.allNonSettledSnoozed ||
    row.snoozedCount > 0 ||
    row.isOverride ||
    row.autoRoutingDefault ||
    row.hasCustomPolicy;
  if (!hasAny) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {row.pausedMode === "block" ? (
        <Badge variant="error" size="sm">
          <PauseCircleIcon aria-hidden />
          {row.pausedUntil
            ? gt`Paused until ${{ time: formatUntilTime(row.pausedUntil, timestampFormat) }}`
            : gt`Paused · manual`}
          {row.isPauseInherited && row.pausedByGroupName
            ? ` · ${gt`via ${{ parent: row.pausedByGroupName }}`}`
            : null}
        </Badge>
      ) : row.pausedMode === "throttle" ? (
        <Badge variant="warning" size="sm">
          <GaugeIcon aria-hidden />
          {row.pausedUntil
            ? gt`Throttled · Low until ${{ time: formatUntilTime(row.pausedUntil, timestampFormat) }}`
            : gt`Throttled · Low · manual`}
          {row.isPauseInherited && row.pausedByGroupName
            ? ` · ${gt`via ${{ parent: row.pausedByGroupName }}`}`
            : null}
        </Badge>
      ) : null}
      {row.allNonSettledSnoozed ? (
        <Badge variant="secondary" size="sm">
          <BellOffIcon aria-hidden />
          {row.earliestWakeAt
            ? gt`Snoozed · ${{ wake: snoozeWakeLabel(row.earliestWakeAt, { now: nowIso }, m) }}`
            : gt`Snoozed`}
        </Badge>
      ) : row.snoozedCount > 0 ? (
        <Badge variant="outline" size="sm">
          <BellOffIcon aria-hidden />
          {gt`${{ count: row.snoozedCount }} snoozed`}
        </Badge>
      ) : null}
      {row.isOverride ? (
        <Badge variant="outline" size="sm">
          <ShieldCheckIcon aria-hidden />
          {gt`Override`}
        </Badge>
      ) : row.hasCustomPolicy ? (
        <Badge variant="outline" size="sm">
          <ShieldCheckIcon aria-hidden />
          {gt`Policy`}
        </Badge>
      ) : null}
      {row.autoRoutingDefault ? (
        <Badge variant="info" size="sm">
          <RouteIcon aria-hidden />
          {gt`Auto`}
        </Badge>
      ) : null}
    </div>
  );
}

function GroupsSkeleton() {
  return (
    <div data-slot="usage-groups-loading" className="flex flex-col gap-6">
      <div className="grid gap-4 @3xl/usage-page:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div className="space-y-3 rounded-xl border border-border/60 bg-muted/25 p-4">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-2.5 w-full" />
          <div className="grid grid-cols-4 gap-3 pt-1">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        </div>
        <div className="space-y-3 rounded-xl border border-border/60 bg-muted/25 p-4">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-7 w-44" />
          </div>
          <Skeleton className="h-2.5 w-full" />
          <div className="flex flex-wrap gap-3 pt-1">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-3.5 w-28" />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-8 w-32" />
      </div>
      <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-muted/15">
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="grid gap-3 px-4 py-3.5 @3xl/usage-page:grid-cols-[minmax(0,1.2fr)_minmax(12rem,1fr)_16.5rem] @3xl/usage-page:items-center"
          >
            <div className="space-y-2">
              <Skeleton className="h-4 w-44" />
              <Skeleton className="h-3 w-36" />
            </div>
            <div className="space-y-1.5">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-2 w-full" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-7 w-20" />
              <Skeleton className="h-7 w-20" />
              <Skeleton className="h-7 w-18" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export interface UsageGroupsSectionProps {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly now: number;
  readonly refreshNonce?: number;
}

export interface UsageGroupsSectionViewProps {
  readonly envSnapshots: ReadonlyArray<EnvironmentGroupSnapshot>;
  readonly spendByEnv: Readonly<Record<string, EnvironmentSpendState | undefined>>;
  readonly binding: CatchResetPoolSummary | null;
  readonly now: number;
  readonly timestampFormat: TimestampFormat;
  readonly rate: number;
  readonly overrides: Readonly<Record<string, number>>;
  readonly busyKeys: ReadonlySet<string>;
  readonly onRetryAllSpend: () => void;
  readonly onApplyPausePolicy: (
    environmentId: EnvironmentId,
    groupId: string,
    groupName: string,
    existing: ThreadGroupPolicy | undefined,
    pausedMode: ThreadGroupPauseMode | null,
    pausedUntil: string | null,
  ) => void;
  readonly onSnoozeGroup: (row: GroupRowModel, preset: SnoozePreset) => void;
  readonly onWakeGroup: (row: GroupRowModel) => void;
  readonly onOpenPolicy: (target: {
    readonly environmentId: EnvironmentId;
    readonly group: ThreadGroup;
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  }) => void;
  readonly resolveSnoozeMenuPresets?: (
    now: Date,
    timestampFormat: TimestampFormat,
    environmentId: EnvironmentId,
  ) => ReadonlyArray<SnoozePreset>;
  readonly pickSnoozeMenuPreset?: (
    shown: ReadonlyArray<SnoozePreset>,
    id: string,
    timestampFormat: TimestampFormat,
    environmentId: EnvironmentId,
  ) => SnoozePreset | undefined;
}

export function UsageGroupsSection({
  selectedEnvironmentIds,
  now,
  refreshNonce = 0,
}: UsageGroupsSectionProps) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const rate = useClientSettings((settings) => settings.usageUsdToIdrRate);
  const overrides = useClientSettings((settings) => settings.usageSubscriptionPricesUsd);

  const [spendByEnv, setSpendByEnv] = useState<Record<string, EnvironmentSpendState>>({});
  const [policyTarget, setPolicyTarget] = useState<{
    readonly environmentId: EnvironmentId;
    readonly group: ThreadGroup;
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  } | null>(null);
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const refreshHandlersRef = useRef<Map<EnvironmentId, () => void>>(new Map());

  const selectionKey = serializeEnvSelection(selectedEnvironmentIds);
  const envSnapshots = useAtomValue(groupsEnvironmentSnapshotsAtom(selectionKey));
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const historyOf = useLimitHistory();
  const usageByDriver = useLimitUsage(selectedEnvironmentIds);
  const persistSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const snoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.snooze,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const unsnoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsnooze,
    { reportFailure: false },
    threadTriagePermitted,
  );

  const timeZone = resolveLocalTimeZone();
  const filteredPresentations = new Map(
    [...presentationsWithProviders].filter(
      ([id]) => selectedEnvironmentIds === null || selectedEnvironmentIds.has(id),
    ),
  );
  const catchResetSettings = envSnapshots.find(
    (snapshot) => snapshot.catchResetSettings !== undefined,
  )?.catchResetSettings;
  const snapshot = buildCatchResetSnapshot({
    presentations: filteredPresentations,
    historyOf,
    now,
    usageByDriver,
    catchResetSettings,
  });
  const binding = snapshot.binding;

  const handleSpendUpdate = (environmentId: EnvironmentId, state: EnvironmentSpendState) => {
    setSpendByEnv((prev) => {
      const current = prev[environmentId];
      if (
        current &&
        current.allowed === state.allowed &&
        current.isPending === state.isPending &&
        current.error === state.error &&
        current.entries === state.entries
      ) {
        return prev;
      }
      return { ...prev, [environmentId]: state };
    });
  };

  const handleRegisterRefresh = (environmentId: EnvironmentId, fn: (() => void) | null) => {
    if (fn) refreshHandlersRef.current.set(environmentId, fn);
    else refreshHandlersRef.current.delete(environmentId);
  };

  const retryAllSpend = () => {
    for (const fn of refreshHandlersRef.current.values()) fn();
  };

  const withBusyKey = async (key: string, action: () => Promise<void>) => {
    setBusyKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    try {
      await action();
    } finally {
      setBusyKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const applyPausePolicy = (
    environmentId: EnvironmentId,
    groupId: string,
    groupName: string,
    existing: ThreadGroupPolicy | undefined,
    pausedMode: ThreadGroupPauseMode | null,
    pausedUntil: string | null,
  ) => {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) {
      toastManager.add({
        type: "warning",
        title: gt`Setting not saved`,
        description: gt`This connection lacks permission to change settings on the selected environment.`,
      });
      return;
    }
    const nextPolicy = buildUpdatedGroupPolicy(existing, pausedMode, pausedUntil);
    const busyKey = `policy:${environmentId}:${groupId}`;
    void withBusyKey(busyKey, async () => {
      const result = await persistSettings({
        environmentId,
        input: {
          patch: {
            threadGroupPolicies: {
              [ThreadGroupId.make(groupId)]: nextPolicy,
            },
          },
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not update group policy`,
          description:
            (error instanceof Error ? thrownErrorMessage(error, messages) : null) ??
            gt`The save failed. Try again.`,
        });
        return;
      }
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title:
            pausedMode === "block"
              ? gt`Paused ${{ group: groupName }}`
              : pausedMode === "throttle"
                ? gt`Throttled ${{ group: groupName }} to Low`
                : gt`Resumed ${{ group: groupName }}`,
        });
      }
    });
  };

  const snoozeGroupMembers = (row: GroupRowModel, preset: SnoozePreset) => {
    if (row.snoozableMembers.length === 0) return;
    const busyKey = `snooze:${row.key}`;
    void withBusyKey(busyKey, async () => {
      const outcomes = await Promise.all(
        row.snoozableMembers.map((thread) =>
          snoozeThreadMutation({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, snoozedUntil: preset.snoozedUntil },
          }),
        ),
      );
      const failures = outcomes.filter((outcome) => outcome._tag === "Failure");
      if (failures.length > 0) {
        const error = squashAtomCommandFailure(failures[0]!);
        toastManager.add({
          type: "error",
          title: gt`Could not snooze group`,
          description:
            (error instanceof Error ? thrownErrorMessage(error, messages) : null) ??
            gt`One or more threads could not be snoozed.`,
        });
      }
    });
  };

  const wakeGroupMembers = (row: GroupRowModel) => {
    if (row.snoozedMembers.length === 0) return;
    const busyKey = `snooze:${row.key}`;
    void withBusyKey(busyKey, async () => {
      const outcomes = await Promise.all(
        row.snoozedMembers.map((thread) =>
          unsnoozeThreadMutation({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, reason: "user" },
          }),
        ),
      );
      const failures = outcomes.filter((outcome) => outcome._tag === "Failure");
      if (failures.length > 0) {
        const error = squashAtomCommandFailure(failures[0]!);
        toastManager.add({
          type: "error",
          title: gt`Could not wake group`,
          description:
            (error instanceof Error ? thrownErrorMessage(error, messages) : null) ??
            gt`One or more threads could not be woken.`,
        });
      }
    });
  };

  return (
    <>
      {envSnapshots.map((env) => (
        <EnvironmentGroupSpendBridge
          key={env.environmentId}
          environmentId={env.environmentId}
          groups={env.groups}
          timeZone={timeZone}
          refreshNonce={refreshNonce}
          onUpdate={handleSpendUpdate}
          onRegisterRefresh={handleRegisterRefresh}
        />
      ))}

      <UsageGroupsSectionView
        envSnapshots={envSnapshots}
        spendByEnv={spendByEnv}
        binding={binding}
        now={now}
        timestampFormat={timestampFormat}
        rate={rate}
        overrides={overrides}
        busyKeys={busyKeys}
        onRetryAllSpend={retryAllSpend}
        onApplyPausePolicy={applyPausePolicy}
        onSnoozeGroup={snoozeGroupMembers}
        onWakeGroup={wakeGroupMembers}
        onOpenPolicy={setPolicyTarget}
      />

      {policyTarget ? (
        <ThreadGroupPolicyDialog
          open
          onOpenChange={(open) => {
            if (!open) setPolicyTarget(null);
          }}
          group={policyTarget.group}
          environmentId={policyTarget.environmentId}
          threads={policyTarget.threads}
        />
      ) : null}
    </>
  );
}

export function UsageGroupsSectionView({
  envSnapshots,
  spendByEnv,
  binding,
  now,
  timestampFormat,
  rate,
  overrides,
  busyKeys,
  onRetryAllSpend,
  onApplyPausePolicy,
  onSnoozeGroup,
  onWakeGroup,
  onOpenPolicy,
  resolveSnoozeMenuPresets,
  pickSnoozeMenuPreset,
}: UsageGroupsSectionViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const [windowKey, setWindowKey] = useState<GroupSpendWindowKey>("sevenDays");
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<GroupFilter>("all");
  const [sort, setSort] = useState<GroupSort>("burn");

  const nowIso = new Date(now).toISOString();
  const nextResetMs =
    binding?.resetsAtMs !== null && binding?.resetsAtMs !== undefined && binding.resetsAtMs > now
      ? binding.resetsAtMs
      : null;

  const rawRows: Omit<GroupRowModel, "reconciledSharePct" | "barColor">[] = [];
  const totalEnvCount = envSnapshots.length;

  for (const env of envSnapshots) {
    const spendState = spendByEnv[env.environmentId];
    const spendByGroupId = new Map<string, ThreadSpend>(
      (spendState?.entries ?? []).map((entry) => [entry.groupId, entry.spend]),
    );
    const groupNameById = new Map(
      env.groups.map((entry) => [entry.canonical.id, entry.canonical.name]),
    );

    for (const entry of env.groups) {
      const { canonical, members } = entry;
      const nonSettledMembers = members.filter((thread) => thread.settledOverride !== "settled");
      const snoozedMembers = nonSettledMembers.filter((thread) =>
        effectiveSnoozed(thread, { now: nowIso }),
      );
      const snoozableMembers = nonSettledMembers.filter((thread) =>
        canSnooze(thread, { now: nowIso }),
      );
      const workingCount = nonSettledMembers.filter(
        (thread) => !effectiveSnoozed(thread, { now: nowIso }) && isThreadWorking(thread),
      ).length;
      const needsYouCount = nonSettledMembers.filter(threadNeedsYou).length;
      let earliestWakeAt: string | null = null;
      let earliestWakeMs = Number.POSITIVE_INFINITY;
      for (const thread of snoozedMembers) {
        if (!thread.snoozedUntil) continue;
        const wakeMs = Date.parse(thread.snoozedUntil);
        if (Number.isFinite(wakeMs) && wakeMs < earliestWakeMs) {
          earliestWakeMs = wakeMs;
          earliestWakeAt = thread.snoozedUntil;
        }
      }

      const effectivePolicy = resolveEffectiveGroupPolicy(canonical.group, env.policies, now);
      const directPolicy = env.policies[canonical.id] ?? null;
      const pauseActive = isGroupPauseActive(effectivePolicy, now);
      const pausedByGroupId = pauseActive ? effectivePolicy.pausedByGroupId : null;
      const parentPolicy =
        pausedByGroupId !== null ? (env.policies[pausedByGroupId] ?? null) : null;
      const hasCustomPolicy =
        directPolicy !== null &&
        (directPolicy.mode === "override" ||
          directPolicy.effortCeiling !== null ||
          directPolicy.autoRoutingDefault ||
          directPolicy.defaultModelSelection !== null ||
          Object.keys(directPolicy.modelRules).length > 0);

      const spend = spendByGroupId.get(canonical.id);
      const summary = spend
        ? summarizeGroupPeriod(spend[windowKey], overrides, rate)
        : { percent: 0, idr: null, partial: false };

      rawRows.push({
        key: `${env.environmentId}:${canonical.id}`,
        environmentId: env.environmentId,
        environmentLabel: env.label,
        canWriteSettings: env.canWriteSettings,
        canonical,
        members,
        allEnvThreads: env.threads,
        directPolicy,
        parentPolicy,
        pausedMode: pauseActive ? effectivePolicy.pausedMode : null,
        pausedUntil: pauseActive ? effectivePolicy.pausedUntil : null,
        pausedByGroupId,
        pausedByGroupName:
          pausedByGroupId !== null ? (groupNameById.get(pausedByGroupId) ?? null) : null,
        isPauseInherited: pausedByGroupId !== null && pausedByGroupId !== canonical.id,
        hasCustomPolicy,
        isOverride: directPolicy?.mode === "override",
        autoRoutingDefault: effectivePolicy.autoRoutingDefault,
        workingCount,
        needsYouCount,
        totalCount: members.length,
        snoozedCount: snoozedMembers.length,
        allNonSettledSnoozed:
          nonSettledMembers.length > 0 && snoozedMembers.length === nonSettledMembers.length,
        earliestWakeAt,
        snoozedMembers,
        snoozableMembers,
        percent: summary.percent,
        idr: summary.idr,
        partial: summary.partial,
      });
    }
  }

  const burningSorted = [...rawRows]
    .filter((row) => row.percent > 0)
    .toSorted((a, b) => b.percent - a.percent || a.canonical.name.localeCompare(b.canonical.name));
  const reconciledPercentages = reconcileRoundedPercentages(
    burningSorted.map((row) => row.percent),
  );
  const reconciledByKey = new Map<string, number>();
  const colorByKey = new Map<string, string>();
  burningSorted.forEach((row, index) => {
    reconciledByKey.set(row.key, reconciledPercentages[index] ?? 0);
    colorByKey.set(
      row.key,
      index < MAX_LEGEND_GROUPS
        ? BURN_SHARE_COLORS[index]!
        : BURN_SHARE_COLORS[BURN_SHARE_COLORS.length - 1]!,
    );
  });

  const rows: GroupRowModel[] = rawRows.map((row) => ({
    ...row,
    reconciledSharePct: reconciledByKey.get(row.key) ?? 0,
    barColor: colorByKey.get(row.key) ?? null,
  }));

  const envsWithGroups = envSnapshots.filter((env) => env.groups.length > 0);
  const anySpendPending = envsWithGroups.some(
    (env) => spendByEnv[env.environmentId]?.isPending === true,
  );
  const allSpendInitialPending =
    envsWithGroups.length > 0 &&
    envsWithGroups.every((env) => {
      const state = spendByEnv[env.environmentId];
      return !state || (state.isPending && state.entries.length === 0);
    });
  const deniedEnvCount = envsWithGroups.filter(
    (env) => spendByEnv[env.environmentId]?.allowed === false,
  ).length;
  const allSpendDenied = envsWithGroups.length > 0 && deniedEnvCount === envsWithGroups.length;
  const erroredEnvs = envsWithGroups.filter(
    (env) => (spendByEnv[env.environmentId]?.error ?? null) !== null,
  );
  const allSpendErrored = envsWithGroups.length > 0 && erroredEnvs.length === envsWithGroups.length;

  const duplicateNames = new Set<string>();
  const seenNames = new Set<string>();
  for (const row of burningSorted) {
    const normalized = row.canonical.name.toLowerCase();
    if (seenNames.has(normalized)) duplicateNames.add(normalized);
    seenNames.add(normalized);
  }

  const shareSegments: ShareSegment[] = [];
  if (burningSorted.length > MAX_LEGEND_GROUPS + 1) {
    for (let index = 0; index < MAX_LEGEND_GROUPS; index += 1) {
      const row = burningSorted[index]!;
      const value = reconciledPercentages[index] ?? 0;
      const baseLabel =
        duplicateNames.has(row.canonical.name.toLowerCase()) && totalEnvCount > 1
          ? `${row.canonical.name} (${row.environmentLabel})`
          : duplicateNames.has(row.canonical.name.toLowerCase())
            ? `${row.canonical.name} · ${row.canonical.id.slice(0, 4)}`
            : row.canonical.name;
      shareSegments.push({
        label: baseLabel,
        value,
        color: BURN_SHARE_COLORS[index]!,
      });
    }
    const otherValue = reconciledPercentages
      .slice(MAX_LEGEND_GROUPS)
      .reduce((sum, value) => sum + value, 0);
    if (otherValue > 0) {
      shareSegments.push({
        label: gt`Other`,
        value: otherValue,
        color: BURN_SHARE_COLORS[BURN_SHARE_COLORS.length - 1]!,
      });
    }
  } else {
    burningSorted.forEach((row, index) => {
      const value = reconciledPercentages[index] ?? 0;
      const baseLabel =
        duplicateNames.has(row.canonical.name.toLowerCase()) && totalEnvCount > 1
          ? `${row.canonical.name} (${row.environmentLabel})`
          : duplicateNames.has(row.canonical.name.toLowerCase())
            ? `${row.canonical.name} · ${row.canonical.id.slice(0, 4)}`
            : row.canonical.name;
      shareSegments.push({
        label: baseLabel,
        value,
        color: BURN_SHARE_COLORS[Math.min(index, BURN_SHARE_COLORS.length - 1)]!,
      });
    });
  }

  const normalizedQuery = foldSearchText(searchQuery.trim());
  const filteredRows = rows
    .filter((row) => {
      if (filter === "burning" && row.percent <= 0) return false;
      if (filter === "paused" && row.pausedMode === null) return false;
      if (filter === "snoozed" && !row.allNonSettledSnoozed && row.snoozedCount === 0) return false;
      if (normalizedQuery.length > 0) {
        const haystack = foldSearchText(
          `${row.canonical.name} ${row.canonical.breadcrumb} ${row.environmentLabel}`,
        );
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    })
    .toSorted((a, b) => {
      if (sort === "active") {
        return (
          b.workingCount - a.workingCount ||
          b.needsYouCount - a.needsYouCount ||
          b.percent - a.percent ||
          a.canonical.name.localeCompare(b.canonical.name)
        );
      }
      if (sort === "name") {
        return (
          a.canonical.name.localeCompare(b.canonical.name) ||
          a.canonical.breadcrumb.localeCompare(b.canonical.breadcrumb)
        );
      }
      return (
        b.percent - a.percent ||
        b.workingCount - a.workingCount ||
        a.canonical.name.localeCompare(b.canonical.name)
      );
    });

  const totalGroups = rows.length;
  const totalWorkingThreads = rows.reduce((sum, row) => {
    // Only count root-level groups to avoid double counting nested members.
    return row.canonical.depth === 0 ? sum + row.workingCount : sum;
  }, 0);
  const pausedGroupCount = rows.filter((row) => row.pausedMode !== null).length;
  const snoozedGroupCount = rows.filter((row) => row.allNonSettledSnoozed).length;
  const anyPartial = rows.some((row) => row.partial);
  const activeSortOption = SORT_OPTIONS.find((option) => option.value === sort) ?? SORT_OPTIONS[0]!;
  const hasFilters = normalizedQuery.length > 0 || filter !== "all";
  const formatSharePct = (value: number) => `${Math.round(value)}%`;

  const renderPauseAction = (row: GroupRowModel) => {
    const busy = busyKeys.has(`policy:${row.environmentId}:${row.canonical.id}`);
    const canWriteSettings = row.canWriteSettings;
    const parentId = row.pausedByGroupId;
    const parentName = row.pausedByGroupName ?? parentId ?? "";
    const durationNow = now;
    const resetLabel =
      nextResetMs !== null
        ? formatResetClock(nextResetMs, binding?.budget.timeZone ?? null, timestampFormat)
        : null;

    const pauseMenuItems = (
      <>
        <MenuGroup>
          <MenuGroupLabel>{gt`Pause (blocks new runs)`}</MenuGroupLabel>
          {nextResetMs !== null ? (
            <MenuItem
              onClick={() =>
                onApplyPausePolicy(
                  row.environmentId,
                  row.canonical.id,
                  row.canonical.name,
                  row.directPolicy ?? undefined,
                  "block",
                  new Date(nextResetMs).toISOString(),
                )
              }
            >
              <TimerIcon aria-hidden />
              <span>{gt`Until next reset`}</span>
              {resetLabel ? <MenuItemDetail>{resetLabel}</MenuItemDetail> : null}
            </MenuItem>
          ) : null}
          <MenuItem
            onClick={() =>
              onApplyPausePolicy(
                row.environmentId,
                row.canonical.id,
                row.canonical.name,
                row.directPolicy ?? undefined,
                "block",
                new Date(durationNow + HOUR_MS).toISOString(),
              )
            }
          >
            <ClockIcon aria-hidden />
            <span>{gt`For 1 hour`}</span>
          </MenuItem>
          <MenuItem
            onClick={() =>
              onApplyPausePolicy(
                row.environmentId,
                row.canonical.id,
                row.canonical.name,
                row.directPolicy ?? undefined,
                "block",
                new Date(durationNow + DAY_MS).toISOString(),
              )
            }
          >
            <CalendarDaysIcon aria-hidden />
            <span>{gt`For 24 hours`}</span>
          </MenuItem>
          <MenuItem
            onClick={() =>
              onApplyPausePolicy(
                row.environmentId,
                row.canonical.id,
                row.canonical.name,
                row.directPolicy ?? undefined,
                "block",
                null,
              )
            }
          >
            <PauseCircleIcon aria-hidden />
            <span>{gt`Until resumed`}</span>
          </MenuItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{gt`Soft throttle (Low effort)`}</MenuGroupLabel>
          {nextResetMs !== null ? (
            <MenuItem
              onClick={() =>
                onApplyPausePolicy(
                  row.environmentId,
                  row.canonical.id,
                  row.canonical.name,
                  row.directPolicy ?? undefined,
                  "throttle",
                  new Date(nextResetMs).toISOString(),
                )
              }
            >
              <GaugeIcon aria-hidden />
              <span>{gt`Until next reset`}</span>
              {resetLabel ? <MenuItemDetail>{resetLabel}</MenuItemDetail> : null}
            </MenuItem>
          ) : null}
          <MenuItem
            onClick={() =>
              onApplyPausePolicy(
                row.environmentId,
                row.canonical.id,
                row.canonical.name,
                row.directPolicy ?? undefined,
                "throttle",
                new Date(durationNow + DAY_MS).toISOString(),
              )
            }
          >
            <GaugeIcon aria-hidden />
            <span>{gt`For 24 hours`}</span>
          </MenuItem>
          <MenuItem
            onClick={() =>
              onApplyPausePolicy(
                row.environmentId,
                row.canonical.id,
                row.canonical.name,
                row.directPolicy ?? undefined,
                "throttle",
                null,
              )
            }
          >
            <GaugeIcon aria-hidden />
            <span>{gt`Until resumed`}</span>
          </MenuItem>
        </MenuGroup>
      </>
    );

    if (row.pausedMode !== null) {
      return (
        <div className="flex items-center gap-1">
          <Button
            size="compact"
            variant="outline"
            disabled={busy || !canWriteSettings}
            onClick={() => {
              if (row.isPauseInherited && parentId !== null) {
                onApplyPausePolicy(
                  row.environmentId,
                  parentId,
                  parentName,
                  row.parentPolicy ?? undefined,
                  null,
                  null,
                );
                return;
              }
              onApplyPausePolicy(
                row.environmentId,
                row.canonical.id,
                row.canonical.name,
                row.directPolicy ?? undefined,
                null,
                null,
              );
            }}
          >
            <PlayCircleIcon className="size-3.5" aria-hidden />
            {row.isPauseInherited && parentName ? gt`Resume ${{ parent: parentName }}` : gt`Resume`}
          </Button>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="outline"
                  disabled={busy || !canWriteSettings}
                  aria-label={gt`Change pause mode for ${{ group: row.canonical.name }}`}
                />
              }
            >
              <ChevronDownIcon className="size-3.5" aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">{pauseMenuItems}</MenuPopup>
          </Menu>
        </div>
      );
    }

    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="compact"
              variant="outline"
              disabled={busy || !canWriteSettings}
              aria-label={gt`Pause ${{ group: row.canonical.name }}`}
            />
          }
        >
          <PauseCircleIcon className="size-3.5" aria-hidden />
          {gt`Pause`}
          <ChevronDownIcon className="size-3 text-muted-foreground/70" aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">{pauseMenuItems}</MenuPopup>
      </Menu>
    );
  };

  const renderSnoozeAction = (row: GroupRowModel) => {
    const busy = busyKeys.has(`snooze:${row.key}`);
    if (row.allNonSettledSnoozed) {
      return (
        <Button size="compact" variant="outline" disabled={busy} onClick={() => onWakeGroup(row)}>
          <BellIcon className="size-3.5" aria-hidden />
          {gt`Wake`}
        </Button>
      );
    }

    const presets = resolveSnoozeMenuPresets
      ? resolveSnoozeMenuPresets(new Date(now), timestampFormat, row.environmentId)
      : resolveSnoozePresets(new Date(now), timestampFormat, row.environmentId, messages);
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="compact"
              variant="outline"
              disabled={busy || row.snoozableMembers.length === 0}
              aria-label={gt`Snooze ${{ group: row.canonical.name }}`}
            />
          }
        >
          <BellOffIcon className="size-3.5" aria-hidden />
          {gt`Snooze`}
          <ChevronDownIcon className="size-3 text-muted-foreground/70" aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuGroup>
            <MenuGroupLabel>{gt`Hide from Active sidebar (does not block runs)`}</MenuGroupLabel>
            {presets.map((preset) => (
              <MenuItem
                key={preset.id}
                onClick={() => {
                  const picked = pickSnoozeMenuPreset
                    ? pickSnoozeMenuPreset(presets, preset.id, timestampFormat, row.environmentId)
                    : pickSnoozePreset(
                        presets,
                        preset.id,
                        timestampFormat,
                        row.environmentId,
                        messages,
                      );
                  if (picked) onSnoozeGroup(row, picked);
                }}
              >
                <BellOffIcon aria-hidden />
                <span>{preset.label}</span>
                {preset.whenLabel ? <MenuItemDetail>{preset.whenLabel}</MenuItemDetail> : null}
              </MenuItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>
    );
  };

  return (
    <div data-slot="usage-groups-section" className="flex flex-col gap-6">
      {totalGroups === 0 ? (
        <div
          data-slot="usage-groups-empty"
          className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border/60 bg-muted/20 px-6 py-14 text-center"
        >
          <LayersIcon className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium text-foreground">{gt`No thread groups yet`}</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            {gt`Group related threads in the sidebar to track quota burn share, pause runs, or apply model policies together.`}
          </p>
        </div>
      ) : allSpendInitialPending ? (
        <GroupsSkeleton />
      ) : (
        <>
          <div className="grid gap-4 @3xl/usage-page:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
            <section
              aria-label={gt`Quota pool summary`}
              className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border/60 bg-muted/25 p-4"
            >
              {binding ? (
                <>
                  <WorkdayFloorBar summary={binding} now={now} />
                  <PoolSummaryMeta summary={binding} now={now} />
                </>
              ) : (
                <div className="flex items-center gap-2 border-b border-border/60 pb-3 text-xs text-muted-foreground">
                  <GaugeIcon className="size-4 shrink-0" aria-hidden />
                  <span>{gt`No enabled provider quota windows reported.`}</span>
                </div>
              )}

              <dl className="grid grid-cols-2 gap-3 pt-1 @sm/usage-page:grid-cols-4">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <dt className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                    <LayersIcon className="size-3 shrink-0" aria-hidden />
                    {gt`Groups`}
                  </dt>
                  <dd className="text-lg font-semibold text-foreground tabular-nums">
                    {totalGroups}
                  </dd>
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <dt className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                    <ActivityIcon className="size-3 shrink-0" aria-hidden />
                    {gt`Working`}
                  </dt>
                  <dd className="text-lg font-semibold text-foreground tabular-nums">
                    {totalWorkingThreads}
                  </dd>
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <dt className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                    <PauseCircleIcon className="size-3 shrink-0" aria-hidden />
                    {gt`Paused`}
                  </dt>
                  <dd className="text-lg font-semibold text-foreground tabular-nums">
                    {pausedGroupCount}
                  </dd>
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <dt className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                    <BellOffIcon className="size-3 shrink-0" aria-hidden />
                    {gt`Snoozed`}
                  </dt>
                  <dd className="text-lg font-semibold text-foreground tabular-nums">
                    {snoozedGroupCount}
                  </dd>
                </div>
              </dl>
            </section>

            <section
              aria-label={gt`Group burn share`}
              className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-muted/25 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <FlameIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <h2 className="text-sm font-medium text-foreground">{gt`Group burn share`}</h2>
                </div>
                <ToggleGroup
                  aria-label={gt`Group burn share window`}
                  variant="segmented"
                  size="toolbar"
                  value={[windowKey]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (
                      value === "today" ||
                      value === "threeDays" ||
                      value === "sevenDays" ||
                      value === "total"
                    ) {
                      setWindowKey(value);
                    }
                  }}
                >
                  {WINDOW_OPTIONS.map(({ key, label, icon: Icon }) => (
                    <Toggle key={key} value={key}>
                      <Icon className="size-3.5" aria-hidden />
                      {messages(label)}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>

              {allSpendDenied ? (
                <div
                  data-slot="usage-groups-permission-denied"
                  className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-3 text-xs text-muted-foreground"
                >
                  <LockIcon className="size-4 shrink-0" aria-hidden />
                  <span>{gt`Spend attribution requires diagnostics read permission.`}</span>
                </div>
              ) : allSpendErrored ? (
                <div
                  data-slot="usage-groups-error"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-xs text-destructive-foreground"
                >
                  <span className="flex items-center gap-2">
                    <AlertCircleIcon className="size-4 shrink-0" aria-hidden />
                    {gt`Could not load group spend`}
                  </span>
                  <Button size="compact" variant="outline" onClick={onRetryAllSpend}>
                    <RefreshCwIcon className="size-3.5" aria-hidden />
                    {gt`Retry`}
                  </Button>
                </div>
              ) : shareSegments.length > 0 ? (
                <div className="flex flex-col gap-3">
                  <UsageShareTrack segments={shareSegments} format={formatSharePct} />
                  <UsageShareLegend
                    label={gt`Group burn share`}
                    segments={shareSegments}
                    format={formatSharePct}
                  />
                </div>
              ) : (
                <div className="flex flex-1 items-center rounded-lg bg-muted/40 px-3 py-4 text-xs text-muted-foreground">
                  {anySpendPending
                    ? gt`Loading group spend…`
                    : gt`No recorded group quota changes in this window.`}
                </div>
              )}

              {!allSpendDenied && !allSpendErrored && erroredEnvs.length > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-warning-foreground">
                  <span className="flex items-center gap-1.5">
                    <AlertCircleIcon className="size-3.5 shrink-0" aria-hidden />
                    {gt`Some environments could not report group spend.`}
                  </span>
                  <Button size="xs" variant="ghost" onClick={onRetryAllSpend}>
                    <RefreshCwIcon className="size-3" aria-hidden />
                    {gt`Retry`}
                  </Button>
                </div>
              ) : null}
            </section>
          </div>

          <div className="flex flex-col gap-2 @2xl/usage-page:flex-row @2xl/usage-page:items-center">
            <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 text-sm shadow-xs/5 focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/40 dark:bg-input/32">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <Input
                unstyled
                size="sm"
                type="search"
                aria-label={gt`Search groups`}
                placeholder={gt`Search groups…`}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
              {searchQuery.length > 0 ? (
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Clear search`}
                  onClick={() => setSearchQuery("")}
                >
                  <XIcon className="size-3.5" aria-hidden />
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup
                aria-label={gt`Filter groups`}
                variant="segmented"
                size="toolbar"
                value={[filter]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (
                    value === "all" ||
                    value === "burning" ||
                    value === "paused" ||
                    value === "snoozed"
                  ) {
                    setFilter(value);
                  }
                }}
              >
                {FILTER_OPTIONS.map(({ value, label, icon: Icon }) => (
                  <Toggle key={value} value={value}>
                    <Icon className="size-3.5" aria-hidden />
                    {messages(label)}
                  </Toggle>
                ))}
              </ToggleGroup>

              <Menu>
                <MenuTrigger
                  render={<Button variant="outline" size="compact" aria-label={gt`Sort groups`} />}
                >
                  <ArrowUpDownIcon className="size-3.5" aria-hidden />
                  <span>{messages(activeSortOption.label)}</span>
                  <ChevronDownIcon className="size-3 text-muted-foreground/70" aria-hidden />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuRadioGroup
                    value={sort}
                    onValueChange={(value) => {
                      if (value === "burn" || value === "active" || value === "name") {
                        setSort(value);
                      }
                    }}
                  >
                    {SORT_OPTIONS.map(({ value, label, icon: Icon }) => (
                      <MenuRadioItem key={value} value={value} closeOnClick>
                        <span className="flex items-center gap-2">
                          <Icon className="size-3.5 text-muted-foreground" aria-hidden />
                          <span className="flex-1">{messages(label)}</span>
                          <MenuRadioItemIndicator />
                        </span>
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </MenuPopup>
              </Menu>

              <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {gt`${{ shown: filteredRows.length }} of ${{ total: totalGroups }} groups`}
              </span>
            </div>
          </div>

          {filteredRows.length === 0 ? (
            <div
              data-slot="usage-groups-no-results"
              className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border/60 bg-muted/20 px-6 py-10 text-center"
            >
              <SearchIcon className="size-5 text-muted-foreground" aria-hidden />
              <p className="text-sm font-medium text-foreground">{gt`No groups match your filters`}</p>
              {hasFilters ? (
                <Button
                  size="compact"
                  variant="outline"
                  onClick={() => {
                    setSearchQuery("");
                    setFilter("all");
                  }}
                >
                  <RotateCcwIcon className="size-3.5" aria-hidden />
                  {gt`Clear filters`}
                </Button>
              ) : null}
            </div>
          ) : (
            <ul
              data-slot="usage-groups-list"
              className="divide-y divide-border/60 rounded-xl border border-border/60 bg-muted/15"
            >
              {filteredRows.map((row) => {
                const parentNames = threadGroupPath(row.canonical.group)
                  .slice(0, -1)
                  .map((ref) => ref.name)
                  .join(" / ");
                return (
                  <li
                    key={row.key}
                    data-slot="usage-group-row"
                    data-group-id={row.canonical.id}
                    className="flex flex-col gap-3 px-4 py-3.5 @3xl/usage-page:grid @3xl/usage-page:grid-cols-[minmax(0,1.2fr)_minmax(12rem,1fr)_16.5rem] @3xl/usage-page:items-center @3xl/usage-page:gap-4"
                  >
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <div className="min-w-0 flex-1">
                          {parentNames ? (
                            <p className="truncate text-2xs text-muted-foreground">{parentNames}</p>
                          ) : null}
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {row.canonical.name}
                            </span>
                            {totalEnvCount > 1 ? (
                              <Badge variant="outline" size="sm">
                                {row.environmentLabel}
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                        {row.workingCount > 0 ? (
                          <span className="inline-flex items-center gap-1 text-info-foreground">
                            <ActivityIcon className="size-3 shrink-0" aria-hidden />
                            {gt`${{ count: row.workingCount }} working`}
                          </span>
                        ) : null}
                        {row.needsYouCount > 0 ? (
                          <span className="inline-flex items-center gap-1 text-warning-foreground">
                            <AlertCircleIcon className="size-3 shrink-0" aria-hidden />
                            {gt`${{ count: row.needsYouCount }} needs you`}
                          </span>
                        ) : null}
                        <span>
                          {row.totalCount === 1
                            ? gt`1 thread`
                            : gt`${{ count: row.totalCount }} threads`}
                        </span>
                      </div>

                      <GroupStatusBadges
                        row={row}
                        nowIso={nowIso}
                        timestampFormat={timestampFormat}
                      />
                    </div>

                    <div className="flex min-w-0 flex-col gap-1.5 tabular-nums">
                      <div className="flex items-baseline justify-between gap-2 text-xs">
                        <span data-slot="group-burn-share" className="font-medium text-foreground">
                          {row.percent > 0 ? `${row.reconciledSharePct}%` : "0%"}
                        </span>
                        <span className="truncate text-muted-foreground">
                          {row.percent > 0 ? (
                            <>
                              {row.idr !== null && row.idr >= 1
                                ? `≈${RUPIAH.format(row.idr)}`
                                : gt`Unpriced`}
                              {row.partial ? " *" : null}
                            </>
                          ) : (
                            gt`No quota change`
                          )}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-foreground/10">
                        {row.percent > 0 ? (
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(2, Math.min(100, row.reconciledSharePct))}%`,
                              backgroundColor: row.barColor ?? BURN_SHARE_COLORS[0],
                            }}
                          />
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 @3xl/usage-page:justify-end">
                      {renderPauseAction(row)}
                      {renderSnoozeAction(row)}
                      <Button
                        size="compact"
                        variant="outline"
                        aria-label={gt`Policy for ${{ group: row.canonical.name }}`}
                        onClick={() =>
                          onOpenPolicy({
                            environmentId: row.environmentId,
                            group: row.canonical.group,
                            threads: row.allEnvThreads,
                          })
                        }
                      >
                        <ShieldCheckIcon className="size-3.5" aria-hidden />
                        {gt`Policy`}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {anyPartial ? (
            <p className="text-2xs text-muted-foreground">
              {gt`* Includes unpriced or partial provider quota windows · Current on load`}
            </p>
          ) : (
            <p className="text-2xs text-muted-foreground">{gt`Current on load`}</p>
          )}
        </>
      )}
    </div>
  );
}
