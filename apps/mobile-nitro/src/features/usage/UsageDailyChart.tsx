import type { DailyTotals } from "@t3tools/shared/usageMerge";
import { useMemo } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useTheme } from "../../ui/theme.ts";
import { UsageChartView } from "../../ui/UsageChartView.tsx";
import { buildChartDays, type UsageChartMetric } from "./usageChartData.ts";
import { useProviderColors } from "./usageColors.ts";
import { buildPairedChartSeries } from "./usageCompareState.ts";

export interface UsageDailyChartProps {
  readonly days: readonly string[];
  readonly daily: readonly DailyTotals[];
  readonly baselineDays?: readonly string[] | undefined;
  readonly baselineDaily?: readonly DailyTotals[] | undefined;
  readonly summaryStrip?:
    | {
        readonly title: string;
        readonly valueText: string;
        readonly deltaText?: string | undefined;
      }
    | undefined;
  readonly metric: UsageChartMetric;
  readonly height: number;
  readonly onSelectIndex?: (index: number | null) => void;
}

/**
 * Interactive stacked-bar usage chart backed by native Swift Charts on iOS and native Canvas
 * scrubbing on Android. Supports paired baseline bars when `baselineDays` and `baselineDaily`
 * are provided, paired with an optional JS summary strip below the native surface.
 */
export function UsageDailyChart(props: UsageDailyChartProps) {
  const theme = useTheme();
  const colors = useProviderColors();

  const dataJson = useMemo(() => {
    if (props.baselineDays !== undefined && props.baselineDaily !== undefined) {
      const paired = buildPairedChartSeries({
        daysA: props.days,
        dailyA: props.daily,
        daysB: props.baselineDays,
        dailyB: props.baselineDaily,
        metric: props.metric,
      });
      return JSON.stringify(
        paired.buckets.map((bucket) => ({
          day: bucket.current?.day ?? bucket.baseline?.day ?? "",
          total: bucket.current?.total ?? 0,
          baselineTotal: bucket.baseline?.total ?? 0,
          segments: (bucket.current?.values ?? []).map((entry) => ({
            provider: entry.provider,
            value: entry.value,
            color: colors[entry.provider],
          })),
        })),
      );
    }
    const chartDays = buildChartDays(props.days, props.daily, props.metric);
    return JSON.stringify(
      chartDays.map((bucket) => ({
        day: bucket.day,
        total: bucket.total,
        segments: bucket.values.map((entry) => ({
          provider: entry.provider,
          value: entry.value,
          color: colors[entry.provider],
        })),
      })),
    );
  }, [props.days, props.daily, props.baselineDays, props.baselineDaily, props.metric, colors]);

  const chart = (
    <UsageChartView
      dataJson={dataJson}
      ruleColor={theme.muted}
      onSelectIndex={(index) => props.onSelectIndex?.(index >= 0 ? index : null)}
      layout={{ height: props.height, width: "100%" }}
    />
  );

  if (props.summaryStrip === undefined) return chart;

  return (
    <View layout={{ gap: 8 }}>
      {chart}
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 6,
          paddingBottom: 6,
        }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
          <View
            layout={{ width: 8, height: 8 }}
            style={{ background: theme.tertiary, cornerRadius: 2 }}
          />
          <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
            {props.summaryStrip.title}
          </Text>
        </View>
        <Text fontSize={12} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
          {props.summaryStrip.deltaText
            ? `${props.summaryStrip.valueText} (${props.summaryStrip.deltaText})`
            : props.summaryStrip.valueText}
        </Text>
      </View>
    </View>
  );
}
