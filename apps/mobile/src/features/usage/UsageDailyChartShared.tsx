import type { DailyTotals } from "@t3tools/shared/usageMerge";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { cn } from "../../lib/cn";
import { buildPairedChartSeries } from "./usageCompareState";
import type { UsageChartMetric } from "./usageChartData";
import { useProviderColors } from "./usageProviders";

export interface UsageDailyChartProps {
  readonly days: readonly string[];
  readonly daily: readonly DailyTotals[];
  readonly metric: UsageChartMetric;
  readonly height: number;
  readonly baselineDays?: readonly string[] | undefined;
  readonly baselineDaily?: readonly DailyTotals[] | undefined;
  readonly selectedIndex?: number | null | undefined;
  readonly onSelectIndex?: ((index: number | null) => void) | undefined;
}

export function UsageDailyChartShared({
  days,
  daily,
  metric,
  height,
  baselineDays,
  baselineDaily,
  selectedIndex = null,
  onSelectIndex,
}: UsageDailyChartProps) {
  const colors = useProviderColors();
  const gt = useGT();
  const comparing = baselineDays !== undefined && baselineDaily !== undefined;
  const { buckets, peak } = buildPairedChartSeries({
    daysA: days,
    dailyA: daily,
    daysB: baselineDays,
    dailyB: baselineDaily,
    metric,
  });

  return (
    <View style={{ height }} className="flex-row items-end gap-px">
      {buckets.map((bucket) => {
        const selected = selectedIndex === bucket.index;
        const dimmed = selectedIndex !== null && !selected;
        const slot = (
          <View
            className={cn(
              "flex-1 flex-row items-end",
              comparing ? "gap-px" : "",
              dimmed && "opacity-40",
            )}
            style={{ height }}
          >
            {bucket.current !== null ? (
              <View
                style={{
                  height: peak === 0 ? 0 : (bucket.current.total / peak) * height,
                }}
                className="flex-1 flex-col-reverse overflow-hidden rounded-t-sm"
              >
                {/* Use column-reverse: provider values are bottom-first and Hermes lacks toReversed. */}
                {bucket.current.values.map((entry) => (
                  <View
                    key={entry.provider}
                    style={{
                      height: peak === 0 ? 0 : (entry.value / peak) * height,
                      backgroundColor: colors[entry.provider],
                    }}
                  />
                ))}
              </View>
            ) : (
              <View className="flex-1" />
            )}
            {comparing ? (
              bucket.baseline !== null ? (
                <View
                  style={{
                    height: peak === 0 ? 0 : (bucket.baseline.total / peak) * height,
                  }}
                  className="flex-1 rounded-t-sm border border-foreground-muted/50 bg-foreground-muted/30"
                />
              ) : (
                <View className="flex-1" />
              )
            ) : null}
          </View>
        );

        if (!onSelectIndex) {
          return (
            <View key={bucket.index} className="flex-1">
              {slot}
            </View>
          );
        }

        return (
          <Pressable
            key={bucket.index}
            accessibilityRole="button"
            accessibilityLabel={gt`Select chart period ${{ period: bucket.current?.day ?? bucket.baseline?.day ?? String(bucket.index + 1) }}`}
            accessibilityState={{ selected }}
            onPress={() => onSelectIndex(selected ? null : bucket.index)}
            className="flex-1"
          >
            {slot}
          </Pressable>
        );
      })}
    </View>
  );
}
