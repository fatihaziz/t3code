import type { UsageDay } from "@t3tools/contracts";
import type {
  UsageComparisonBaselineMode,
  UsageComparisonSummary,
  UsageComparisonTodayMode,
  UsageComparisonWindowsResult,
} from "@t3tools/shared/usageCompare";
import { formatDayShort, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { msg, type Msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ButtonChip, ChipRow } from "../../ui/MenuChips.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import type { UsageChartMetric } from "./usageChartData.ts";
import {
  shiftDayRangeEdge,
  type CompareControlState,
  type ComparePreset,
  type EvaluatedUsageComparison,
} from "./usageCompareState.ts";

const PRESETS: readonly {
  readonly id: ComparePreset;
  readonly icon: string;
  readonly label: string | Msg;
}[] = [
  { id: "off", icon: "xmark.circle", label: msg({ context: "usage compare preset" })`Off` },
  {
    id: "today",
    icon: "clock",
    label: msg({ context: "usage compare preset" })`Today vs Yesterday`,
  },
  { id: "3d", icon: "arrow.left.arrow.right", label: msg({ context: "usage compare preset" })`3d` },
  { id: "7d", icon: "arrow.left.arrow.right", label: msg({ context: "usage compare preset" })`7d` },
  {
    id: "30d",
    icon: "arrow.left.arrow.right",
    label: msg({ context: "usage compare preset" })`30d`,
  },
  {
    id: "90d",
    icon: "arrow.left.arrow.right",
    label: msg({ context: "usage compare preset" })`90d`,
  },
  {
    id: "custom",
    icon: "calendar.badge.clock",
    label: msg({ context: "usage compare preset" })`Custom`,
  },
];

const TODAY_MODES: readonly {
  readonly id: UsageComparisonTodayMode;
  readonly label: string | Msg;
}[] = [
  { id: "elapsed", label: msg`Match elapsed` },
  { id: "full", label: msg`Full yesterday` },
];

const BASELINE_MODES: readonly {
  readonly id: UsageComparisonBaselineMode;
  readonly label: string | Msg;
}[] = [
  { id: "previous", label: msg("Previous period") },
  { id: "sameWeekdays", label: msg("1w earlier") },
  { id: "custom", label: msg("Custom baseline") },
];

function DateStepButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        minHeight: 32,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingLeft: 10,
        paddingRight: 10,
      }}
      style={{ background: theme.subtle, cornerRadius: 999 }}
    >
      <Icon name={props.icon} size={11} color={theme.iconMuted} />
      <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function DayRangeStepper(props: {
  readonly title: string;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly locale: string;
  readonly onShiftSince: (delta: number) => void;
  readonly onShiftUntil: (delta: number) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <View layout={{ gap: 8 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text fontSize={12} fontWeight="medium" color={theme.muted}>
          {props.title}
        </Text>
        <Text fontSize={12} color={theme.foreground}>
          {`${formatDayShort(props.sinceDay, props.locale)} - ${formatDayShort(props.untilDay, props.locale)}`}
        </Text>
      </View>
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
          <Text fontSize={12} color={theme.tertiary}>
            {m(msg`Start`)}
          </Text>
          <DateStepButton icon="chevron.left" label="-1d" onPress={() => props.onShiftSince(-1)} />
          <DateStepButton icon="chevron.right" label="+1d" onPress={() => props.onShiftSince(1)} />
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text fontSize={12} color={theme.tertiary}>
            {m(msg`End`)}
          </Text>
          <DateStepButton icon="chevron.left" label="-1d" onPress={() => props.onShiftUntil(-1)} />
          <DateStepButton icon="chevron.right" label="+1d" onPress={() => props.onShiftUntil(1)} />
        </View>
      </View>
    </View>
  );
}

function CompareBanner(props: { readonly variant: "warning" | "info"; readonly message: string }) {
  const theme = useTheme();
  const isWarning = props.variant === "warning";
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        padding: 12,
        borderWidth: 1,
      }}
      style={{
        background: isWarning ? theme.warningBackground : theme.subtle,
        borderColor: isWarning ? theme.warningBorder : theme.borderSubtle,
        cornerRadius: 16,
      }}
    >
      <Icon
        name={isWarning ? "exclamationmark.triangle" : "info.circle"}
        size={14}
        color={isWarning ? theme.warningForeground : theme.iconMuted}
      />
      <Text
        fontSize={12}
        color={isWarning ? theme.warningForeground : theme.secondary}
        numberOfLines={0}
        layout={{ flex: 1 }}
      >
        {props.message}
      </Text>
    </View>
  );
}

export function UsageCompareControls(props: {
  readonly state: CompareControlState;
  readonly onChange: (next: CompareControlState) => void;
  readonly todayDay: UsageDay;
  readonly windows: UsageComparisonWindowsResult | null;
  readonly evaluated: EvaluatedUsageComparison | null;
  readonly fullYesterdayMerged: MergedUsage | null;
  readonly metric: UsageChartMetric;
  readonly locale: string;
  readonly showingKept: boolean;
  readonly baselineLoading: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { state, onChange, windows, evaluated, locale } = props;
  const comparing = state.preset !== "off";
  const isMultiDay =
    state.preset === "3d" ||
    state.preset === "7d" ||
    state.preset === "30d" ||
    state.preset === "90d";

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 6 }}>
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="arrow.left.arrow.right" size={13} color={theme.iconMuted} />
            <Text fontSize={12} fontWeight="medium" color={theme.muted}>
              {m(msg`Compare`)}
            </Text>
          </View>
          {comparing && props.baselineLoading ? (
            <Text fontSize={12} color={theme.working}>
              {m(msg`Loading...`)}
            </Text>
          ) : comparing && windows ? (
            <Text fontSize={12} color={theme.tertiary}>
              {evaluated && evaluated.totalCount > 1
                ? m(
                    msg`Comparing ${{
                      comparable: evaluated.comparableCount,
                    }}/${{
                      total: evaluated.totalCount,
                    }}`,
                  )
                : windows.preset === "today"
                  ? windows.todayMode === "elapsed"
                    ? m(msg`Elapsed match`)
                    : m(msg`Full yesterday`)
                  : `${formatDayShort(windows.baseline.sinceDay, locale)} - ${formatDayShort(windows.baseline.untilDay, locale)}`}
            </Text>
          ) : null}
        </View>

        <ChipRow inset={0}>
          {PRESETS.map((preset) => (
            <ButtonChip
              key={preset.id}
              chip={{
                id: preset.id,
                label: m(preset.label),
                icon: preset.icon,
                active: state.preset === preset.id,
                onPress: () => onChange({ ...state, preset: preset.id }),
              }}
            />
          ))}
        </ChipRow>
      </View>

      {comparing && state.preset === "today" ? (
        <View layout={{ gap: 6 }}>
          <ChipRow inset={0}>
            {TODAY_MODES.map((mode) => (
              <ButtonChip
                key={mode.id}
                chip={{
                  id: mode.id,
                  label: m(mode.label),
                  icon: "clock",
                  active: state.todayMode === mode.id,
                  onPress: () => onChange({ ...state, todayMode: mode.id }),
                }}
              />
            ))}
          </ChipRow>
          {state.todayMode === "elapsed" && props.fullYesterdayMerged !== null ? (
            <Text fontSize={12} color={theme.tertiary}>
              {m(
                msg`Full yesterday: ${{
                  value:
                    props.metric === "cost"
                      ? formatUsd(props.fullYesterdayMerged.costUsd, locale)
                      : formatTokens(props.fullYesterdayMerged.totalTokens, locale),
                }}`,
              )}
            </Text>
          ) : null}
        </View>
      ) : null}

      {comparing && isMultiDay ? (
        <View layout={{ gap: 6 }}>
          <ChipRow inset={0}>
            <ButtonChip
              key="completed-days"
              chip={{
                id: "completed-days",
                label: m(msg`Completed days only`),
                icon: state.completedDaysOnly ? "checkmark.circle.fill" : "checkmark.circle",
                active: state.completedDaysOnly,
                onPress: () => onChange({ ...state, completedDaysOnly: !state.completedDaysOnly }),
              }}
            />
          </ChipRow>
          {windows ? (
            <Text fontSize={12} color={theme.muted}>
              {m(
                msg`${{
                  startA: formatDayShort(windows.current.sinceDay, locale),
                }} - ${{
                  endA: formatDayShort(windows.current.untilDay, locale),
                }} vs ${{
                  startB: formatDayShort(windows.baseline.sinceDay, locale),
                }} - ${{
                  endB: formatDayShort(windows.baseline.untilDay, locale),
                }}`,
              )}
            </Text>
          ) : null}
        </View>
      ) : null}

      {comparing && state.preset === "custom" ? (
        <View
          layout={{ gap: 12, padding: 14 }}
          style={{ background: theme.groupedCard, cornerRadius: 20, cornerCurve: "continuous" }}
        >
          <ChipRow inset={0}>
            {BASELINE_MODES.map((mode) => (
              <ButtonChip
                key={mode.id}
                chip={{
                  id: mode.id,
                  label: m(mode.label),
                  icon: "calendar.badge.clock",
                  active: state.baselineMode === mode.id,
                  onPress: () => onChange({ ...state, baselineMode: mode.id }),
                }}
              />
            ))}
          </ChipRow>

          <DayRangeStepper
            title={m(msg`Current range`)}
            sinceDay={state.customRange.sinceDay}
            untilDay={state.customRange.untilDay}
            locale={locale}
            onShiftSince={(delta) =>
              onChange({
                ...state,
                customRange: shiftDayRangeEdge(
                  state.customRange,
                  "sinceDay",
                  delta,
                  props.todayDay,
                ),
              })
            }
            onShiftUntil={(delta) =>
              onChange({
                ...state,
                customRange: shiftDayRangeEdge(
                  state.customRange,
                  "untilDay",
                  delta,
                  props.todayDay,
                ),
              })
            }
          />

          {state.baselineMode === "custom" ? (
            <DayRangeStepper
              title={m(msg`Baseline range`)}
              sinceDay={state.customBaseline.sinceDay}
              untilDay={state.customBaseline.untilDay}
              locale={locale}
              onShiftSince={(delta) =>
                onChange({
                  ...state,
                  customBaseline: shiftDayRangeEdge(
                    state.customBaseline,
                    "sinceDay",
                    delta,
                    props.todayDay,
                  ),
                })
              }
              onShiftUntil={(delta) =>
                onChange({
                  ...state,
                  customBaseline: shiftDayRangeEdge(
                    state.customBaseline,
                    "untilDay",
                    delta,
                    props.todayDay,
                  ),
                })
              }
            />
          ) : null}
        </View>
      ) : null}

      {comparing && (evaluated || windows) ? (
        <UsageComparisonAlerts windows={windows} evaluated={evaluated} />
      ) : null}
    </View>
  );
}

function UsageComparisonAlerts(props: {
  readonly windows: UsageComparisonWindowsResult | null;
  readonly evaluated: EvaluatedUsageComparison | null;
}) {
  const m = useMessages();
  const { windows, evaluated } = props;
  const activeWindows = evaluated?.windows ?? windows;
  const excludedLabels = evaluated?.excludedLabels ?? [];
  const hasComparableEnvironments = evaluated?.hasComparableEnvironments ?? true;
  const mixedUnpricedWarning = evaluated?.comparison.mixedUnpricedWarning ?? false;

  return (
    <View layout={{ gap: 8 }}>
      {evaluated && !hasComparableEnvironments ? (
        <CompareBanner
          variant="warning"
          message={m(
            msg`No environment is healthy in both periods. Connect at least one environment to compare.`,
          )}
        />
      ) : excludedLabels.length > 0 ? (
        <CompareBanner
          variant="warning"
          message={m(
            msg`Excluded from comparison (missing in one period): ${{
              labels: excludedLabels.join(", "),
            }}`,
          )}
        />
      ) : null}

      {activeWindows?.isUnequalSpan ? (
        <CompareBanner
          variant="info"
          message={m(
            msg`Daily averages shown (${{
              daysA: activeWindows.spanDaysA,
            }}d vs ${{
              daysB: activeWindows.spanDaysB,
            }}d)`,
          )}
        />
      ) : null}

      {activeWindows?.tooEarly ? (
        <CompareBanner
          variant="info"
          message={m(
            msg`Less than 1 second elapsed today; hourly comparison starts once 1 second elapses.`,
          )}
        />
      ) : null}

      {activeWindows?.dstNote ? (
        <CompareBanner
          variant="info"
          message={
            activeWindows.dstNote.includes("fewer hours")
              ? m(
                  msg`Yesterday had fewer hours due to a daylight saving transition, so the baseline stops at midnight.`,
                )
              : m(msg`Window spans a daylight saving clock transition (23-hour or 25-hour day).`)
          }
        />
      ) : null}

      {mixedUnpricedWarning ? (
        <CompareBanner
          variant="info"
          message={m(msg`One period includes unpriced usage; cost deltas may be understated.`)}
        />
      ) : null}
    </View>
  );
}

export function formatBaselineTotalText(input: {
  readonly comparison: UsageComparisonSummary;
  readonly metric: UsageChartMetric;
  readonly locale: string;
  readonly unavailableLabel: string;
  readonly unpricedLabel: string;
}): string {
  const delta = input.metric === "cost" ? input.comparison.costUsd : input.comparison.totalTokens;
  if (delta.state === "unavailable") return input.unavailableLabel;
  if (delta.state === "unpriced" && delta.baseline === null) return input.unpricedLabel;
  if (delta.baseline === null) return input.unavailableLabel;
  return input.metric === "cost"
    ? formatUsd(delta.baseline, input.locale)
    : formatTokens(delta.baseline, input.locale);
}
