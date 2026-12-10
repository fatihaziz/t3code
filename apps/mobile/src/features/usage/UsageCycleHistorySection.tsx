import { useAtomValue } from "@effect/atom-react";
import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type UsageQuotaCycle,
  type UsageQuotaHistory,
  type UsageQuotaWindowEfficiency,
} from "@t3tools/contracts";
import type {
  LimitAccount,
  LimitPresentations,
  LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { QUOTA_TOKEN_EFFICIENCY_TOOLTIP } from "@t3tools/shared/usageLimitsCopy";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, useMessages, Var, msg, plural, part } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { UsageDeltaBadge } from "./UsageDeltaBadge";
import { UsageQuotaComparisonRow, UsageQuotaEfficiencyRow } from "./UsageQuotaEfficiencyBlock";
import {
  collectScopeTargetsForAccount,
  computeCycleUsedDelta,
  filterAndSortQuotaCycles,
  formatCompactUsedPercent,
  formatCycleRelativeAge,
  resolveCycleEfficiencyPresentation,
} from "./usageCompareState";

interface HistoryTargetEntry {
  readonly environmentId: EnvironmentId;
  readonly scopeTargetKeys: ReadonlySet<string>;
  readonly canRead: boolean;
  readonly result: AsyncResult.AsyncResult<UsageQuotaHistory, unknown> | null;
}

const NO_HISTORY_ATOM: Atom.Atom<readonly HistoryTargetEntry[]> = Atom.make<
  readonly HistoryTargetEntry[]
>([]);

export function UsageCycleHistorySection(props: {
  readonly presentations: LimitPresentations;
  readonly account: LimitAccount;
  readonly windowId: string;
  readonly windowKind: LimitPoolWindow["kind"];
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const nowMs = useNowMinuteMs();
  const [expanded, setExpanded] = useState(false);

  const targets = useMemo(
    () => collectScopeTargetsForAccount(props.presentations, props.account),
    [props.presentations, props.account],
  );

  const historyAtom = useMemo(
    (): Atom.Atom<readonly HistoryTargetEntry[]> =>
      targets.length === 0
        ? NO_HISTORY_ATOM
        : Atom.make((get) =>
            targets.map((target) => {
              const session = get(environmentSession.sessionStateAtom(target.environmentId));
              const canRead = sessionHasScope(session, AuthDiagnosticsReadScope);
              return {
                environmentId: target.environmentId,
                scopeTargetKeys: target.scopeTargetKeys,
                canRead,
                result: canRead
                  ? get(
                      serverEnvironment.usageQuotaHistory({
                        environmentId: target.environmentId,
                        input: {
                          driver: props.account.driver,
                          includeSnapshots: false,
                          includeTokenEfficiency: true,
                        },
                      }),
                    )
                  : null,
              };
            }),
          ),
    [targets, props.account.driver],
  );

  const entries = useAtomValue(historyAtom);

  const scopeKeys = useMemo(() => {
    const set = new Set<string>();
    for (const target of targets) {
      for (const key of target.scopeTargetKeys) set.add(key);
    }
    return set;
  }, [targets]);

  const { trackingSince, isLoading, hasError, allDenied, cycles, liveWindowEfficiencies } =
    useMemo(() => {
      const collected: UsageQuotaCycle[] = [];
      const live: UsageQuotaWindowEfficiency[] = [];
      let earliestTrackingSince: string | null = null;
      let loading = false;
      let errored = false;
      let denied = entries.length > 0 && entries.every((entry) => !entry.canRead);

      for (const entry of entries) {
        if (!entry.canRead || entry.result === null) continue;
        denied = false;
        if (entry.result.waiting) loading = true;
        if (entry.result._tag === "Failure") errored = true;
        const history = AsyncResult.getOrElse(entry.result, () => null);
        if (!history) continue;
        collected.push(...history.cycles);
        for (const window of history.windowEfficiencies ?? []) {
          if (window.windowId === props.windowId && scopeKeys.has(window.scopeTargetKey)) {
            live.push(window);
          }
        }
        if (
          history.trackingSince !== null &&
          (earliestTrackingSince === null || history.trackingSince < earliestTrackingSince)
        ) {
          earliestTrackingSince = history.trackingSince;
        }
      }

      return {
        trackingSince: earliestTrackingSince,
        isLoading: loading,
        hasError: errored,
        allDenied: denied,
        cycles: filterAndSortQuotaCycles(collected, props.windowId, props.windowKind, scopeKeys),
        liveWindowEfficiencies: live,
      };
    }, [entries, props.windowId, props.windowKind, scopeKeys]);

  const formatObservation = (cycle: UsageQuotaCycle): string => {
    const usedText = formatCompactUsedPercent(cycle.lastUsedPercent, locale);
    if (cycle.observationBadgeKind === "atReset") {
      return m(msg`At reset (${{ percent: usedText }}%)`);
    }
    const observedMs = Date.parse(cycle.lastObservedAt);
    const age = formatCycleRelativeAge(Number.isNaN(observedMs) ? 0 : nowMs - observedMs);
    const ageText =
      age.unit === "now"
        ? m(msg`just now`)
        : age.unit === "m"
          ? m(msg`${{ count: age.value }}m ago`)
          : age.unit === "h"
            ? m(msg`${{ count: age.value }}h ago`)
            : m(msg`${{ count: age.value }}d ago`);
    return m(msg`Last observed: ${{ percent: usedText }}% (${{ age: ageText }})`);
  };

  const formatShortDate = (iso: string) => {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return iso;
    return new Date(ms).toLocaleDateString(locale === "en" ? undefined : locale, {
      month: "short",
      day: "numeric",
    });
  };

  return (
    <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Cycle history`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        className="min-h-8 flex-row items-center justify-between gap-3 active:opacity-70"
      >
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView name="clock" size={16} tintColorClassName="accent-icon" />
          <Text className="text-sm font-t3-medium text-foreground">
            <T>Cycle history</T>
          </Text>
          {cycles.length > 0 ? (
            <View className="rounded-full bg-subtle px-2 py-0.5">
              <Text className="text-xs tabular-nums text-foreground-muted">{cycles.length}</Text>
            </View>
          ) : null}
        </View>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-icon-muted"
        />
      </Pressable>

      {expanded ? (
        <View className="gap-3 border-t border-border-subtle pt-3">
          <View className="flex-row items-start gap-2 rounded-xl bg-subtle px-3 py-2.5">
            <SymbolView name="info.circle" size={14} tintColorClassName="accent-icon-muted" />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-xs font-t3-medium text-foreground">
                <T>Capacity: Unavailable</T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>
                  Provider capacity is not reported and is not inferred from token-to-quota ratios.
                </T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                {m(QUOTA_TOKEN_EFFICIENCY_TOOLTIP)}
              </Text>
              {trackingSince ? (
                <Text className="text-xs text-foreground-tertiary">
                  <T>
                    Tracking since <Var>{formatShortDate(trackingSince)}</Var>
                  </T>
                </Text>
              ) : null}
            </View>
          </View>

          {allDenied ? (
            <Text className="text-sm text-foreground-muted">
              <T>Cycle history requires diagnostics permission on this environment.</T>
            </Text>
          ) : isLoading && cycles.length === 0 ? (
            <View className="flex-row items-center gap-2 py-2">
              <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
              <Text className="text-sm text-foreground-muted">
                <T>Loading cycle history…</T>
              </Text>
            </View>
          ) : hasError && cycles.length === 0 ? (
            <Text className="text-sm text-foreground-muted">
              <T>Could not load cycle history from this environment.</T>
            </Text>
          ) : cycles.length === 0 ? (
            <Text className="text-sm text-foreground-muted">
              <T>
                No recorded cycles yet. Cycle history collects forward from upcoming quota checks.
              </T>
            </Text>
          ) : (
            <View className="gap-2.5">
              {cycles.map((cycle, index) => {
                const delta = computeCycleUsedDelta(cycles, index);
                const prev = cycles[index + 1];
                const epochChanged =
                  prev !== undefined && prev.accountScopeKey !== cycle.accountScopeKey;
                const presentation = resolveCycleEfficiencyPresentation({
                  cycle,
                  allCycles: cycles,
                  index,
                  liveWindowEfficiencies,
                });
                const isComplete = presentation.completeness === "complete";
                const endLabel =
                  cycle.closedAt !== null
                    ? formatShortDate(cycle.closedAt)
                    : cycle.resetsAt !== null
                      ? formatShortDate(cycle.resetsAt)
                      : gt`In progress`;

                return (
                  <View
                    key={cycle.id}
                    className={cn("gap-1.5", index > 0 && "border-t border-border-subtle pt-2.5")}
                  >
                    <View className="flex-row flex-wrap items-center justify-between gap-2">
                      <View className="min-w-0 flex-row items-center gap-1.5">
                        <Text className="text-sm font-t3-medium tabular-nums text-foreground">
                          {`${formatShortDate(cycle.startedAt)} - ${endLabel}`}
                        </Text>
                        {cycle.closedAt === null ? (
                          <View className="rounded-full bg-update px-2 py-0.5">
                            <Text className="text-xs font-t3-medium text-update-foreground">
                              <T>Active</T>
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      {delta !== null ? (
                        <UsageDeltaBadge delta={delta} locale={locale} compact />
                      ) : epochChanged ? (
                        <Text className="text-xs text-foreground-tertiary">
                          <T>New account session</T>
                        </Text>
                      ) : null}
                    </View>

                    <Text className="text-xs tabular-nums text-foreground-muted">
                      {formatObservation(cycle)}
                    </Text>

                    <UsageQuotaEfficiencyRow
                      efficiency={presentation.efficiency}
                      soFar={presentation.isSoFar}
                    />
                    <UsageQuotaComparisonRow comparison={presentation.comparison} />

                    <View className="flex-row flex-wrap items-center justify-between gap-2">
                      <Text className="text-xs tabular-nums text-foreground-tertiary">
                        {`${m(
                          msg`Peak ${{
                            peak: formatCompactUsedPercent(cycle.peakUsedPercent, locale),
                          }}%`,
                        )} · ${m(
                          msg`${plural(
                            { count: cycle.sampleCount },
                            {
                              one: part`${{ count: cycle.sampleCount }} sample`,
                              other: part`${{ count: cycle.sampleCount }} samples`,
                            },
                          )}`,
                        )}`}
                      </Text>
                      <View className="flex-row items-center gap-1">
                        <SymbolView
                          name={isComplete ? "checkmark.circle" : "exclamationmark.triangle"}
                          size={12}
                          tintColorClassName={
                            isComplete
                              ? "accent-adaptive-emerald-600-400"
                              : "accent-warning-foreground"
                          }
                        />
                        <Text
                          className={cn(
                            "text-xs font-t3-medium",
                            isComplete
                              ? "text-adaptive-emerald-700-300"
                              : "text-warning-foreground",
                          )}
                        >
                          {isComplete ? <T>Complete</T> : <T>Partial</T>}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}
