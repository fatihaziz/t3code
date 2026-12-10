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
import { msg, part, plural } from "gt-i18n";
import { useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { environmentSession, serverEnvironment, sessionHasScope } from "../../state/server.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { UsageDeltaBadge } from "./UsageDeltaBadge.tsx";
import { UsageQuotaComparisonRow, UsageQuotaEfficiencyRow } from "./UsageQuotaEfficiencyBlock.tsx";
import { useNowMinuteMs } from "./UsageLimits.tsx";
import {
  collectScopeTargetsForAccount,
  computeCycleUsedDelta,
  filterAndSortQuotaCycles,
  formatCompactUsedPercent,
  formatCycleRelativeAge,
  resolveCycleEfficiencyPresentation,
} from "./usageCompareState.ts";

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
  const theme = useTheme();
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
    <View
      layout={{ gap: 12, padding: 16 }}
      style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
    >
      <Pressable
        onPress={() => setExpanded((value) => !value)}
        layout={{
          minHeight: 36,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="clock" size={16} color={theme.icon} />
          <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
            {m(msg`Cycle history`)}
          </Text>
          {cycles.length > 0 ? (
            <View
              layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
              style={{ background: theme.subtle, cornerRadius: 999 }}
            >
              <Text fontSize={12} color={theme.muted}>
                {String(cycles.length)}
              </Text>
            </View>
          ) : null}
        </View>
        <Icon name={expanded ? "chevron.up" : "chevron.down"} size={14} color={theme.iconMuted} />
      </Pressable>

      {expanded ? (
        <View layout={{ gap: 12 }}>
          <View layout={{ height: 1 }} style={{ background: theme.separator }} />
          <View
            layout={{ flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 10 }}
            style={{ background: theme.subtle, cornerRadius: 12 }}
          >
            <Icon name="info.circle" size={14} color={theme.iconMuted} />
            <View layout={{ flex: 1, gap: 2 }}>
              <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                {m(msg`Capacity: Unavailable`)}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={0}>
                {m(
                  msg`Provider capacity is not reported and is not inferred from token-to-quota ratios.`,
                )}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={0}>
                {m(QUOTA_TOKEN_EFFICIENCY_TOOLTIP)}
              </Text>
              {trackingSince ? (
                <Text fontSize={12} color={theme.tertiary}>
                  {m(msg`Tracking since ${{ date: formatShortDate(trackingSince) }}`)}
                </Text>
              ) : null}
            </View>
          </View>

          {allDenied ? (
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {m(msg`Cycle history requires diagnostics permission on this environment.`)}
            </Text>
          ) : isLoading && cycles.length === 0 ? (
            <Text fontSize={14} color={theme.muted}>
              {m(msg`Loading cycle history...`)}
            </Text>
          ) : hasError && cycles.length === 0 ? (
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {m(msg`Could not load cycle history from this environment.`)}
            </Text>
          ) : cycles.length === 0 ? (
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {m(
                msg`No recorded cycles yet. Cycle history collects forward from upcoming quota checks.`,
              )}
            </Text>
          ) : (
            <View layout={{ gap: 10 }}>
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
                      : m(msg`In progress`);

                return (
                  <View key={cycle.id} layout={{ gap: 6 }}>
                    {index > 0 ? (
                      <View
                        layout={{ height: 1, marginBottom: 4 }}
                        style={{ background: theme.separator }}
                      />
                    ) : null}
                    <View
                      layout={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                          {`${formatShortDate(cycle.startedAt)} - ${endLabel}`}
                        </Text>
                        {cycle.closedAt === null ? (
                          <View
                            layout={{
                              paddingLeft: 8,
                              paddingRight: 8,
                              paddingTop: 2,
                              paddingBottom: 2,
                            }}
                            style={{ background: theme.subtle, cornerRadius: 999 }}
                          >
                            <Text fontSize={12} fontWeight="medium" color={theme.working}>
                              {m(msg`Active`)}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      {delta !== null ? (
                        <UsageDeltaBadge delta={delta} locale={locale} compact />
                      ) : epochChanged ? (
                        <Text fontSize={12} color={theme.tertiary}>
                          {m(msg`New account session`)}
                        </Text>
                      ) : null}
                    </View>

                    <Text fontSize={12} color={theme.muted}>
                      {formatObservation(cycle)}
                    </Text>

                    <UsageQuotaEfficiencyRow
                      efficiency={presentation.efficiency}
                      soFar={presentation.isSoFar}
                    />
                    <UsageQuotaComparisonRow comparison={presentation.comparison} />

                    <View
                      layout={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <Text fontSize={12} color={theme.tertiary}>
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
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <Icon
                          name={isComplete ? "checkmark.circle" : "exclamationmark.triangle"}
                          size={12}
                          color={isComplete ? theme.done : theme.warningForeground}
                        />
                        <Text
                          fontSize={12}
                          fontWeight="medium"
                          color={isComplete ? theme.done : theme.warningForeground}
                        >
                          {isComplete ? m(msg`Complete`) : m(msg`Partial`)}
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
