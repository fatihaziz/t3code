import type { UsageMetricDelta } from "@t3tools/shared/usageCompare";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { formatDeltaAbsoluteDiff, formatDeltaValueSummary } from "./usageCompareState";

function deltaAppearance(delta: UsageMetricDelta): {
  readonly icon: AppSymbolName;
  readonly pillClassName: string;
  readonly textClassName: string;
  readonly iconTintClassName: string;
} {
  switch (delta.state) {
    case "up":
      return {
        icon: "arrow.up",
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
        iconTintClassName: "accent-warning-foreground",
      };
    case "new":
      return {
        icon: "arrow.up",
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
        iconTintClassName: "accent-update-foreground",
      };
    case "down":
      return {
        icon: "arrow.down",
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
        iconTintClassName: "accent-adaptive-emerald-600-400",
      };
    case "unavailable":
    case "unpriced":
      return {
        icon: "exclamationmark.triangle",
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
        iconTintClassName: "accent-icon-muted",
      };
    case "flat":
    case "zero":
      return {
        icon: "minus",
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
        iconTintClassName: "accent-icon-muted",
      };
  }
}

export function UsageDeltaBadge(props: {
  readonly delta: UsageMetricDelta;
  readonly locale: string;
  readonly showAbsolute?: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const { delta, locale } = props;
  const appearance = deltaAppearance(delta);

  const valueText = formatDeltaValueSummary(delta, locale, {
    newLabel: gt({ context: "new baseline delta badge" })`New`,
    unavailableLabel: gt({ context: "unavailable baseline delta badge" })`Unavailable`,
    unpricedLabel: gt({ context: "unpriced model delta badge" })`Unpriced`,
    perDaySuffix: (value) => gt`${{ value }}/d`,
  });

  const absText =
    props.showAbsolute === true
      ? formatDeltaAbsoluteDiff(delta, locale, (value) => gt`${{ value }}/d`)
      : null;

  const label = absText ? `${valueText} (${absText})` : valueText;

  const accessibilityLabel =
    delta.state === "unavailable"
      ? gt`Baseline unavailable`
      : delta.state === "unpriced"
        ? gt`Unpriced baseline`
        : delta.state === "new"
          ? absText
            ? gt`New activity compared with zero baseline, ${{ change: absText }}`
            : gt`New activity compared with zero baseline`
          : delta.state === "flat" || delta.state === "zero"
            ? gt`No change: ${{ change: label }}`
            : delta.state === "up"
              ? gt`Increased by ${{ change: label }}`
              : gt`Decreased by ${{ change: label }}`;

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={accessibilityLabel}
      className={cn(
        "flex-row items-center gap-1 self-start rounded-full",
        props.compact ? "px-2 py-0.5" : "px-2.5 py-1",
        appearance.pillClassName,
      )}
    >
      <SymbolView
        name={appearance.icon}
        size={props.compact ? 10 : 12}
        tintColorClassName={appearance.iconTintClassName}
      />
      <Text
        className={cn(
          "font-t3-medium tabular-nums",
          props.compact ? "text-xs" : "text-xs",
          appearance.textClassName,
        )}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}
