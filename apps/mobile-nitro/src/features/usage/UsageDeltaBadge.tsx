import type { UsageMetricDelta } from "@t3tools/shared/usageCompare";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { formatDeltaAbsoluteDiff, formatDeltaValueSummary } from "./usageCompareState.ts";

function deltaStyle(
  delta: UsageMetricDelta,
  theme: Theme,
): {
  readonly icon: string;
  readonly background: string;
  readonly foreground: string;
} {
  switch (delta.state) {
    case "up":
      return {
        icon: "arrow.up",
        background: theme.warningBackground,
        foreground: theme.warningForeground,
      };
    case "new":
      return {
        icon: "arrow.up",
        background: theme.subtle,
        foreground: theme.working,
      };
    case "down":
      return {
        icon: "arrow.down",
        background: theme.subtle,
        foreground: theme.done,
      };
    case "unavailable":
    case "unpriced":
      return {
        icon: "exclamationmark.triangle",
        background: theme.subtle,
        foreground: theme.secondary,
      };
    case "flat":
    case "zero":
      return {
        icon: "minus",
        background: theme.subtle,
        foreground: theme.secondary,
      };
  }
}

export function UsageDeltaBadge(props: {
  readonly delta: UsageMetricDelta;
  readonly locale: string;
  readonly showAbsolute?: boolean;
  readonly compact?: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { delta, locale } = props;
  const style = deltaStyle(delta, theme);

  const valueText = formatDeltaValueSummary(delta, locale, {
    newLabel: m(msg({ context: "new baseline delta badge" })`New`),
    unavailableLabel: m(msg({ context: "unavailable baseline delta badge" })`Unavailable`),
    unpricedLabel: m(msg({ context: "unpriced model delta badge" })`Unpriced`),
    perDaySuffix: (value) => m(msg`${{ value }}/d`),
  });

  const absText =
    props.showAbsolute === true
      ? formatDeltaAbsoluteDiff(delta, locale, (value) => m(msg`${{ value }}/d`))
      : null;

  const label = absText ? `${valueText} (${absText})` : valueText;

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: 4,
        paddingLeft: props.compact ? 8 : 10,
        paddingRight: props.compact ? 8 : 10,
        paddingTop: props.compact ? 2 : 4,
        paddingBottom: props.compact ? 2 : 4,
      }}
      style={{ background: style.background, cornerRadius: 999 }}
    >
      <Icon name={style.icon} size={props.compact ? 10 : 12} color={style.foreground} />
      <Text fontSize={12} fontWeight="medium" color={style.foreground} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}
