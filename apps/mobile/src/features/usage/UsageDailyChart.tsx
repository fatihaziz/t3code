import { UsageDailyChartShared, type UsageDailyChartProps } from "./UsageDailyChartShared";

export type { UsageDailyChartProps };

export function UsageDailyChart(props: UsageDailyChartProps) {
  return <UsageDailyChartShared {...props} />;
}
