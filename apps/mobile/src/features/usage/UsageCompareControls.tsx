import type { UsageDay } from "@t3tools/contracts";
import type {
  UsageComparisonSummary,
  UsageComparisonWindowsResult,
} from "@t3tools/shared/usageCompare";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { Notice } from "../../components/ui/Notice";
import { cn } from "../../lib/cn";
import {
  shiftDayRangeEdge,
  type EvaluatedUsageComparison,
  type MobileCompareControlState,
} from "./usageCompareState";
import { usageAxisDayLabel } from "./usageAxisLabels";
import type { UsageChartMetric } from "./usageChartData";

const PRESETS = [
  { id: "off", icon: "xmark.circle", label: msg({ context: "usage compare preset" })`Off` },
  {
    id: "today",
    icon: "clock",
    label: msg({ context: "usage compare preset" })`Today vs Yesterday`,
  },
  {
    id: "3d",
    icon: "arrow.left.arrow.right",
    label: msg({ context: "usage compare preset" })`3d`,
  },
  {
    id: "7d",
    icon: "arrow.left.arrow.right",
    label: msg({ context: "usage compare preset" })`7d`,
  },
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
] as const;

const TODAY_MODES = [
  { id: "elapsed", icon: "clock", label: msg("Match elapsed") },
  { id: "full", icon: "calendar.badge.clock", label: msg("Full yesterday") },
] as const;

const BASELINE_MODES = [
  { id: "previous", icon: "arrow.left", label: msg("Previous period") },
  { id: "sameWeekdays", icon: "calendar.badge.clock", label: msg("1w earlier") },
  { id: "custom", icon: "slider.horizontal.3", label: msg("Custom baseline") },
] as const;

function DateStepButton(props: {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      className="min-h-8 flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
    >
      <SymbolView name={props.icon} size={12} tintColorClassName="accent-icon" />
      <Text className="text-xs font-t3-medium text-foreground">{props.label}</Text>
    </Pressable>
  );
}

function RangeEditorRow(props: {
  readonly title: string;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly locale: string;
  readonly onShiftSince: (delta: number) => void;
  readonly onShiftUntil: (delta: number) => void;
}) {
  const gt = useGT();
  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs font-t3-medium text-foreground-muted">{props.title}</Text>
        <Text className="text-xs tabular-nums text-foreground">
          {`${usageAxisDayLabel(props.sinceDay, props.locale)} - ${usageAxisDayLabel(props.untilDay, props.locale)}`}
        </Text>
      </View>
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5">
          <Text className="text-xs text-foreground-tertiary">
            <T>Start</T>
          </Text>
          <DateStepButton
            icon="chevron.left"
            label="-1d"
            accessibilityLabel={gt`Move start date 1 day earlier`}
            onPress={() => props.onShiftSince(-1)}
          />
          <DateStepButton
            icon="chevron.right"
            label="+1d"
            accessibilityLabel={gt`Move start date 1 day later`}
            onPress={() => props.onShiftSince(1)}
          />
        </View>
        <View className="flex-row items-center gap-1.5">
          <Text className="text-xs text-foreground-tertiary">
            <T>End</T>
          </Text>
          <DateStepButton
            icon="chevron.left"
            label="-1d"
            accessibilityLabel={gt`Move end date 1 day earlier`}
            onPress={() => props.onShiftUntil(-1)}
          />
          <DateStepButton
            icon="chevron.right"
            label="+1d"
            accessibilityLabel={gt`Move end date 1 day later`}
            onPress={() => props.onShiftUntil(1)}
          />
        </View>
      </View>
    </View>
  );
}

export function UsageCompareControls(props: {
  readonly state: MobileCompareControlState;
  readonly onChange: (next: MobileCompareControlState) => void;
  readonly todayDay: UsageDay;
  readonly windows: UsageComparisonWindowsResult | null;
  readonly evaluated: EvaluatedUsageComparison | null;
  readonly fullYesterdayMerged: MergedUsage | null;
  readonly metric: UsageChartMetric;
  readonly locale: string;
  readonly showingKept: boolean;
  readonly baselineLoading: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { state, onChange, windows, evaluated, locale } = props;
  const comparing = state.preset !== "off";
  const isMultiDay =
    state.preset === "3d" ||
    state.preset === "7d" ||
    state.preset === "30d" ||
    state.preset === "90d";

  return (
    <View className="gap-3">
      <View className="gap-2">
        <View className="flex-row items-center justify-between gap-2 px-1">
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name="arrow.left.arrow.right"
              size={13}
              tintColorClassName="accent-icon-muted"
            />
            <Text className="text-xs font-t3-medium text-foreground-muted">
              <T>Compare</T>
            </Text>
          </View>
          {windows?.todayInProgress ? (
            <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
              <SymbolView name="clock" size={11} tintColorClassName="accent-icon-muted" />
              <Text className="text-xs text-foreground-muted">
                <T>Today in progress</T>
              </Text>
            </View>
          ) : null}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View className="flex-row items-center gap-2">
            {PRESETS.map((preset) => (
              <Chip
                key={preset.id}
                label={m(preset.label)}
                icon={preset.icon}
                selected={state.preset === preset.id}
                onPress={() => onChange({ ...state, preset: preset.id })}
              />
            ))}
          </View>
        </ScrollView>
      </View>

      {comparing && state.preset === "today" ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <View className="flex-row flex-wrap items-center gap-2">
            {TODAY_MODES.map((mode) => (
              <Chip
                key={mode.id}
                label={m(mode.label)}
                icon={mode.icon}
                size="small"
                selected={state.todayMode === mode.id}
                onPress={() => onChange({ ...state, todayMode: mode.id })}
              />
            ))}
          </View>
          {state.todayMode === "elapsed" && props.fullYesterdayMerged ? (
            <Text className="text-xs tabular-nums text-foreground-muted">
              <T>
                Full yesterday:{" "}
                <Var>
                  {props.metric === "cost"
                    ? formatUsd(props.fullYesterdayMerged.costUsd, locale)
                    : formatTokens(props.fullYesterdayMerged.totalTokens, locale)}
                </Var>
              </T>
            </Text>
          ) : null}
        </View>
      ) : null}

      {comparing && isMultiDay ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Chip
            label={gt`Completed days only`}
            icon={state.completedDaysOnly ? "checkmark.circle.fill" : "checkmark.circle"}
            size="small"
            selected={state.completedDaysOnly}
            onPress={() => onChange({ ...state, completedDaysOnly: !state.completedDaysOnly })}
          />
          {windows ? (
            <Text className="text-xs tabular-nums text-foreground-muted">
              {m(
                msg`${{
                  startA: usageAxisDayLabel(windows.current.sinceDay, locale),
                }} - ${{
                  endA: usageAxisDayLabel(windows.current.untilDay, locale),
                }} vs ${{
                  startB: usageAxisDayLabel(windows.baseline.sinceDay, locale),
                }} - ${{
                  endB: usageAxisDayLabel(windows.baseline.untilDay, locale),
                }}`,
              )}
            </Text>
          ) : null}
        </View>
      ) : null}

      {comparing && state.preset === "custom" ? (
        <View className="gap-3 rounded-[20px] border-continuous bg-grouped-card p-3.5">
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View className="flex-row items-center gap-2">
              {BASELINE_MODES.map((mode) => (
                <Chip
                  key={mode.id}
                  label={m(mode.label)}
                  icon={mode.icon}
                  size="small"
                  selected={state.baselineMode === mode.id}
                  onPress={() => onChange({ ...state, baselineMode: mode.id })}
                />
              ))}
            </View>
          </ScrollView>
          <RangeEditorRow
            title={gt`Current range`}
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
            <View className="border-t border-border-subtle pt-3">
              <RangeEditorRow
                title={gt`Baseline range`}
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
            </View>
          ) : null}
        </View>
      ) : null}

      {comparing && (props.showingKept || props.baselineLoading) ? (
        <View
          className={cn(
            "flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-2",
          )}
        >
          <SymbolView name="clock" size={14} tintColorClassName="accent-adaptive-sky-600-400" />
          <Text className="text-xs text-adaptive-sky-600-400">
            {props.baselineLoading ? (
              <T>Loading baseline comparison…</T>
            ) : (
              <T>Updating comparison…</T>
            )}
          </Text>
        </View>
      ) : null}

      {comparing && evaluated?.intersection.hasExcluded ? (
        <Notice
          icon="exclamationmark.triangle"
          message={
            evaluated.hasComparableEnvironments
              ? gt`Excluded from comparison (${{ environments: evaluated.excludedLabels.join(", ") }}): unavailable in current or baseline period. Comparing ${{ comparable: evaluated.comparableCount }} of ${{ total: evaluated.totalCount }} environments.`
              : gt`Baseline unavailable (${{ environments: evaluated.excludedLabels.join(", ") }}): no environments healthy in both periods.`
          }
        />
      ) : null}

      {comparing && windows?.isUnequalSpan ? (
        <Notice
          icon="exclamationmark.triangle"
          message={gt`Comparing ${{ spanA: windows.spanDaysA }} days against ${{ spanB: windows.spanDaysB }} days. Percentage deltas show daily average rates.`}
        />
      ) : null}

      {comparing && windows?.tooEarly ? (
        <Notice
          icon="info.circle"
          message={gt`Less than 1 second elapsed today; hourly comparison starts once 1 second elapses.`}
        />
      ) : null}

      {comparing && windows?.dstNote ? (
        <Notice
          icon="info.circle"
          message={
            windows.dstNote.includes("fewer hours")
              ? gt`Yesterday had fewer hours due to a daylight saving transition, so the baseline stops at midnight.`
              : gt`Window spans a daylight saving clock transition (23-hour or 25-hour day).`
          }
        />
      ) : null}

      {comparing && (evaluated?.comparison.mixedUnpricedWarning ?? false) ? (
        <Notice
          icon="exclamationmark.triangle"
          message={gt`Unpriced model share differs between periods; cost deltas reflect priced records only.`}
        />
      ) : null}
    </View>
  );
}

export function compareHeroSubtitle(
  comparison: UsageComparisonSummary | null,
  baselineMerged: MergedUsage | null,
  metric: UsageChartMetric,
  locale: string,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!comparison) return null;
  const delta = metric === "cost" ? comparison.costUsd : comparison.totalTokens;
  if (delta.state === "unavailable" || !baselineMerged) {
    return gt`Baseline unavailable`;
  }
  if (delta.state === "unpriced" && delta.baseline === null) {
    return gt`vs ${{ baseline: gt({ context: "unpriced model delta badge" })`Unpriced` }} baseline`;
  }
  const baseFormatted =
    metric === "cost"
      ? formatUsd(baselineMerged.costUsd, locale)
      : formatTokens(baselineMerged.totalTokens, locale);
  return gt`vs ${{ baseline: baseFormatted }} baseline`;
}
