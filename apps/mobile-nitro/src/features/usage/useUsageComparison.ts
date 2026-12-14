import {
  type EnvironmentId,
  type UsageProviderKind,
  type UsageDay,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import { computeComparisonWindows, formatUsageDayInTimeZone } from "@t3tools/shared/usageCompare";
import { useCallback, useMemo, useState } from "react";

import { useUsage, type EnvironmentUsageStatus } from "../../state/usage.ts";
import { useNowMinuteMs } from "./UsageLimits.tsx";
import {
  buildComparisonPairKey,
  buildComparisonSelectionKey,
  createInitialCompareState,
  resolveCompareWindows,
  sameComparisonEnvironments,
  selectShownComparison,
  type CompareControlState,
  type ComparisonDisplayState,
  type SettledComparisonSnapshot,
} from "./usageCompareState.ts";

export interface UseUsageComparisonResult extends ComparisonDisplayState {
  readonly active: boolean;
  readonly timeZone: string;
  readonly todayDay: UsageDay;
  readonly windows: ReturnType<typeof resolveCompareWindows>;
  readonly environmentsA: readonly EnvironmentUsageStatus[];
  readonly environmentsB: readonly EnvironmentUsageStatus[];
  readonly isPending: boolean;
  readonly refresh: () => Promise<void>;
}

export function useNitroCompareControls(): {
  readonly state: CompareControlState;
  readonly setState: React.Dispatch<React.SetStateAction<CompareControlState>>;
  readonly timeZone: string;
  readonly nowMs: number;
} {
  const nowMs = useNowMinuteMs();
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const [state, setState] = useState<CompareControlState>(() =>
    createInitialCompareState(nowMs, timeZone),
  );
  return { state, setState, timeZone, nowMs };
}

export function useUsageComparison(input: {
  readonly state: CompareControlState;
  readonly nowMs: number;
  readonly timeZone: string;
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly load: boolean;
  readonly idleWindow: UsageSummaryInput;
}): UseUsageComparisonResult {
  const active = input.state.preset !== "off";
  const todayDay = formatUsageDayInTimeZone(input.nowMs, input.timeZone);
  const windows = useMemo(
    () => (active ? resolveCompareWindows(input.state, input.nowMs, input.timeZone) : null),
    [active, input.state, input.nowMs, input.timeZone],
  );
  const shouldLoad = active && input.load && !(windows?.tooEarly ?? false);

  const loadFullYesterday =
    shouldLoad && windows !== null && windows.preset === "today" && windows.todayMode === "elapsed";

  const fullYesterdayWindow = useMemo(
    () =>
      loadFullYesterday
        ? computeComparisonWindows(
            { preset: "today", todayMode: "full" },
            input.nowMs,
            input.timeZone,
          ).baseline.input
        : input.idleWindow,
    [loadFullYesterday, input.nowMs, input.timeZone, input.idleWindow],
  );

  // Reuse idleWindow when comparison is inactive so mobile-nitro triggers zero extra usage queries.
  const windowA = shouldLoad && windows ? windows.current.input : input.idleWindow;
  const windowB = shouldLoad && windows ? windows.baseline.input : input.idleWindow;

  const usageA = useUsage(windowA, input.selectedEnvironmentIds, input.hiddenProviders);
  const usageB = useUsage(windowB, input.selectedEnvironmentIds, input.hiddenProviders);
  const usageFullYesterday = useUsage(
    fullYesterdayWindow,
    input.selectedEnvironmentIds,
    input.hiddenProviders,
  );

  const selectionKey = useMemo(
    () => buildComparisonSelectionKey(input.selectedEnvironmentIds),
    [input.selectedEnvironmentIds],
  );
  const pairKey = useMemo(
    () => (windows === null ? "" : buildComparisonPairKey(windows, selectionKey)),
    [windows, selectionKey],
  );

  const [settled, setSettled] = useState<SettledComparisonSnapshot | null>(null);

  const reconciled = useMemo(() => {
    if (windows === null || !shouldLoad) {
      return {
        nextSettled: null,
        display: {
          shown: null,
          fullYesterdayMerged: null,
          showingKept: false,
          baselineLoading: false,
          currentOnlyMerged: null,
        } satisfies ComparisonDisplayState,
      };
    }
    return selectShownComparison({
      pairKey,
      selectionKey,
      windows,
      currentEnvironments: usageA.selectedEnvironments,
      baselineEnvironments: usageB.selectedEnvironments,
      currentPending: usageA.isPending,
      baselinePending: usageB.isPending,
      fullYesterdayEnvironments: loadFullYesterday
        ? usageFullYesterday.selectedEnvironments
        : undefined,
      fullYesterdayPending: loadFullYesterday ? usageFullYesterday.isPending : false,
      lastSettled: settled,
    });
  }, [
    windows,
    shouldLoad,
    pairKey,
    selectionKey,
    usageA.selectedEnvironments,
    usageB.selectedEnvironments,
    usageA.isPending,
    usageB.isPending,
    loadFullYesterday,
    usageFullYesterday.selectedEnvironments,
    usageFullYesterday.isPending,
    settled,
  ]);

  if (
    reconciled.nextSettled !== null &&
    (settled === null ||
      settled.pairKey !== reconciled.nextSettled.pairKey ||
      settled.selectionKey !== reconciled.nextSettled.selectionKey ||
      !sameComparisonEnvironments(
        settled.currentEnvironments,
        reconciled.nextSettled.currentEnvironments,
      ) ||
      !sameComparisonEnvironments(
        settled.baselineEnvironments,
        reconciled.nextSettled.baselineEnvironments,
      ) ||
      !sameComparisonEnvironments(
        settled.fullYesterdayEnvironments,
        reconciled.nextSettled.fullYesterdayEnvironments,
      ))
  ) {
    setSettled(reconciled.nextSettled);
  } else if (
    reconciled.nextSettled === null &&
    settled !== null &&
    (!active || (windows?.tooEarly ?? false))
  ) {
    setSettled(null);
  }

  const refreshA = usageA.refresh;
  const refreshB = usageB.refresh;
  const refreshFullYesterday = usageFullYesterday.refresh;

  const refresh = useCallback(async () => {
    if (!windows || windows.tooEarly) return;
    await Promise.all([
      refreshA(windows.current.input),
      refreshB(windows.baseline.input),
      ...(loadFullYesterday ? [refreshFullYesterday(fullYesterdayWindow)] : []),
    ]);
  }, [windows, refreshA, refreshB, loadFullYesterday, refreshFullYesterday, fullYesterdayWindow]);

  const isPending =
    shouldLoad &&
    reconciled.display.shown === null &&
    reconciled.display.currentOnlyMerged === null &&
    (usageA.isPending || usageB.isPending);

  return {
    active,
    timeZone: input.timeZone,
    todayDay,
    windows,
    environmentsA: usageA.selectedEnvironments,
    environmentsB: usageB.selectedEnvironments,
    isPending,
    refresh,
    ...reconciled.display,
  };
}
