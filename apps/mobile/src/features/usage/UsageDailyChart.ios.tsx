import { Chart, Host, type ChartDataPoint } from "@expo/ui/swift-ui";
import { frame } from "@expo/ui/swift-ui/modifiers";

import { buildChartDays } from "./usageChartData";
import { UsageDailyChartShared, type UsageDailyChartProps } from "./UsageDailyChartShared";
import { useProviderColors } from "./usageProviders";

export type { UsageDailyChartProps };

export function UsageDailyChart(props: UsageDailyChartProps) {
  const colors = useProviderColors();

  // When comparing two periods, fall back to the RN paired-bar view so Current stacked bars
  // and Baseline companion bars share one unified Y-scale and interactive A-vs-B scrub.
  if (props.baselineDaily !== undefined && props.baselineDays !== undefined) {
    return <UsageDailyChartShared {...props} />;
  }

  const data: ChartDataPoint[] = buildChartDays(props.days, props.daily, props.metric).flatMap(
    (day) =>
      day.values.map((entry) => ({
        x: day.day,
        y: entry.value,
        color: colors[entry.provider],
      })),
  );

  return (
    <Host style={{ height: props.height, width: "100%" }}>
      <Chart
        type="bar"
        data={data}
        animate
        showGrid={false}
        barStyle={{ cornerRadius: 2 }}
        modifiers={[frame({ height: props.height })]}
      />
    </Host>
  );
}
