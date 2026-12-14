import { type EnvironmentId, type UsageProviderKind, type UsageDay } from "@t3tools/contracts";
import { computeComparisonWindows, formatUsageDayInTimeZone } from "@t3tools/shared/usageCompare";
import { makeWindow } from "@t3tools/shared/usageFormat";
import { useCallback, useMemo, useState } from "react";

import { useNowMinuteMs } from "../../lib/clock";
import { useUsage, type EnvironmentUsageStatus } from "../../state/usage";
import {
  buildComparisonPairKey,
  buildComparisonSelectionKey,
  createInitialCompareState,
  resolveMobileComparisonWindows,
  sameComparisonEnvironments,
  selectShownComparison,
  type ComparisonDisplayState,
  type MobileCompareControlState,
  type SettledComparisonSnapshot,
} from "./usageCompareState";

const FALLBACK_WINDOW = makeWindow(1);

export interface UseUsageComparisonResult extends ComparisonDisplayState {
  readonly active: boolean;
  readonly timeZone: string;
  readonly todayDay: UsageDay;
  readonly windows: ReturnType<typeof resolveMobileComparisonWindows>;
  readonly environmentsA: readonly EnvironmentUsageStatus[];
  readonly environmentsB: readonly EnvironmentUsageStatus[];
  readonly isPending: boolean;
  readonly refresh: () => Promise<void>;
}

export function useMobileCompareControls(): {
  readonly state: MobileCompareControlState;
  readonly setState: React.Dispatch<React.SetStateAction<MobileCompareControlState>>;
  readonly timeZone: string;
  readonly nowMs: number;
} {
  const nowMs = useNowMinuteMs(true);
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const [state, setState] = useState<MobileCompareControlState>(() =>
    createInitialCompareState(nowMs, timeZone),
  );
  return { state, setState, timeZone, nowMs };
}

export function useUsageComparison(input: {
  readonly state: MobileCompareControlState;
  readonly nowMs: number;
  readonly timeZone: string;
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly load: boolean;
}): UseUsageComparisonResult {
  const active = input.state.preset !== "off";
  const todayDay = formatUsageDayInTimeZone(input.nowMs, input.timeZone);
  const windows = useMemo(
    () =>
      active ? resolveMobileComparisonWindows(input.state, input.nowMs, input.timeZone) : null,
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
        : FALLBACK_WINDOW,
    [loadFullYesterday, input.nowMs, input.timeZone],
  );

  const usageA = useUsage(
    windows?.current.input ?? FALLBACK_WINDOW,
    input.selectedEnvironmentIds,
    input.hiddenProviders,
    shouldLoad,
  );
  const usageB = useUsage(
    windows?.baseline.input ?? FALLBACK_WINDOW,
    input.selectedEnvironmentIds,
    input.hiddenProviders,
    shouldLoad,
  );
  const usageFullYesterday = useUsage(
    fullYesterdayWindow,
    input.selectedEnvironmentIds,
    input.hiddenProviders,
    loadFullYesterday,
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
