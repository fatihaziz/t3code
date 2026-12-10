import { useMemo, useState } from "react";
import {
  AuthDiagnosticsReadScope,
  DEFAULT_USAGE_QUOTA_EFFICIENCY_SCALE,
  DEFAULT_USAGE_USD_TO_IDR_RATE,
  type EnvironmentId,
  type ProviderDriverKind,
  type QuotaTokenEfficiency,
  type QuotaTokenEfficiencyComparison,
  type UsageQuotaEfficiencyScale,
  type UsageQuotaHistory,
} from "@t3tools/contracts";
import {
  QUOTA_TOKEN_EFFICIENCY_SO_FAR_LABEL,
  QUOTA_TOKEN_EFFICIENCY_TOOLTIP,
  formatQuotaTokenEfficiencyComparisonDisplay,
  formatQuotaTokenEfficiencyDisplay,
} from "@t3tools/shared/usageLimitsCopy";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { cn } from "../../lib/cn";
import { mobilePreferencesAtom } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import type { DriverEnvironmentPair, ResolvedPoolEfficiencyEntry } from "./usageCompareState";

interface DriverHistoryAtomEntry {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
  readonly canRead: boolean;
  readonly result: AsyncResult.AsyncResult<UsageQuotaHistory, unknown> | null;
}

export interface DriverQuotaHistoryState {
  readonly historyByEnvironment: ReadonlyMap<
    EnvironmentId,
    { readonly history: UsageQuotaHistory | null }
  >;
  readonly isLoading: boolean;
  readonly hasError: boolean;
  readonly allDenied: boolean;
  readonly hasResolvedHistory: boolean;
}

const NO_DRIVER_HISTORY_ATOM: Atom.Atom<readonly DriverHistoryAtomEntry[]> = Atom.make<
  readonly DriverHistoryAtomEntry[]
>([]);

/**
 * Client-backed scale and rate shared by every quota efficiency readout. Both are resolved so
 * callers can render the segmented control without handling the optional preference fields.
 */
export function useQuotaEfficiencyDisplayOptions(): {
  readonly scale: UsageQuotaEfficiencyScale;
  readonly usdToIdrRate: number;
} {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const value = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  return {
    scale: value?.usageQuotaEfficiencyScale ?? DEFAULT_USAGE_QUOTA_EFFICIENCY_SCALE,
    usdToIdrRate: value?.usageUsdToIdrRate ?? DEFAULT_USAGE_USD_TO_IDR_RATE,
  };
}

/**
 * Fetches quota history (with window token efficiencies enabled) once per `(environmentId, driver)`
 * pair, sharing the cached `usageQuotaHistory` atom with Cycle history.
 */
export function useDriverQuotaHistories(
  pairs: readonly DriverEnvironmentPair[],
  active = true,
): ReadonlyMap<ProviderDriverKind, DriverQuotaHistoryState> {
  const pairKey = pairs.map((pair) => `${pair.environmentId}\0${pair.driver}`).join("\n");

  const historyAtom = useMemo((): Atom.Atom<readonly DriverHistoryAtomEntry[]> => {
    if (pairKey.length === 0) return NO_DRIVER_HISTORY_ATOM;
    const stablePairs = pairKey.split("\n").map((line) => {
      const separator = line.indexOf("\0");
      return {
        environmentId: line.slice(0, separator) as EnvironmentId,
        driver: line.slice(separator + 1) as ProviderDriverKind,
      };
    });
    return Atom.make((get) =>
      stablePairs.map((pair) => {
        const session = get(environmentSession.sessionStateAtom(pair.environmentId));
        const canRead = sessionHasScope(session, AuthDiagnosticsReadScope);
        return {
          environmentId: pair.environmentId,
          driver: pair.driver,
          canRead,
          result: canRead
            ? get(
                serverEnvironment.usageQuotaHistory({
                  environmentId: pair.environmentId,
                  input: {
                    driver: pair.driver,
                    includeSnapshots: false,
                    includeTokenEfficiency: true,
                  },
                }),
              )
            : null,
        };
      }),
    );
  }, [pairKey]);

  const entries = useAtomValueWhileVisible(historyAtom, active);

  return useMemo(() => {
    const grouped = new Map<ProviderDriverKind, DriverHistoryAtomEntry[]>();
    for (const entry of entries) {
      const bucket = grouped.get(entry.driver);
      if (bucket) {
        bucket.push(entry);
      } else {
        grouped.set(entry.driver, [entry]);
      }
    }

    const states = new Map<ProviderDriverKind, DriverQuotaHistoryState>();
    for (const [driver, driverEntries] of grouped) {
      const historyByEnvironment = new Map<
        EnvironmentId,
        { readonly history: UsageQuotaHistory | null }
      >();
      let isLoading = false;
      let hasError = false;
      let allDenied = driverEntries.length > 0 && driverEntries.every((item) => !item.canRead);
      let hasResolvedHistory = false;

      for (const item of driverEntries) {
        if (!item.canRead || item.result === null) {
          historyByEnvironment.set(item.environmentId, { history: null });
          continue;
        }
        allDenied = false;
        if (item.result.waiting) isLoading = true;
        if (item.result._tag === "Failure") hasError = true;
        const history = AsyncResult.getOrElse(item.result, () => null);
        if (history !== null) hasResolvedHistory = true;
        historyByEnvironment.set(item.environmentId, { history });
      }

      states.set(driver, {
        historyByEnvironment,
        isLoading,
        hasError,
        allDenied,
        hasResolvedHistory,
      });
    }
    return states;
  }, [entries]);
}

function EfficiencyValueText(props: {
  readonly efficiency: QuotaTokenEfficiency;
  readonly soFar?: boolean;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const displayOptions = useQuotaEfficiencyDisplayOptions();
  const display = formatQuotaTokenEfficiencyDisplay(props.efficiency, locale, m, displayOptions);

  if (display.kind === "estimate") {
    return (
      <Text className="text-xs text-foreground-muted">
        <Text className="font-t3-medium text-foreground">{display.label}</Text>
        {props.soFar ? ` · ${m(QUOTA_TOKEN_EFFICIENCY_SO_FAR_LABEL)}` : null}
        {": "}
        <Text className="font-t3-medium tabular-nums text-foreground">{display.valueText}</Text>
        {display.costText !== null ? ` · ${display.costText}` : null}
      </Text>
    );
  }

  return (
    <Text className="text-xs text-foreground-muted">
      {`${display.label} · ${display.reasonText}`}
    </Text>
  );
}

/** Compact single-line token efficiency row used inside Cycle history rows. */
export function UsageQuotaEfficiencyRow(props: {
  readonly efficiency: QuotaTokenEfficiency;
  readonly soFar?: boolean;
}) {
  return (
    <View className="flex-row items-center gap-1.5">
      <SymbolView
        name={props.efficiency.kind === "estimate" ? "chart.bar.xaxis" : "exclamationmark.triangle"}
        size={12}
        tintColorClassName={
          props.efficiency.kind === "estimate" ? "accent-icon" : "accent-icon-muted"
        }
      />
      <View className="min-w-0 flex-1">
        <EfficiencyValueText efficiency={props.efficiency} soFar={props.soFar} />
      </View>
    </View>
  );
}

/**
 * Estimate change against the previous completed cycle: both values, the absolute and % change
 * with an arrow icon and sign, or the reason the two are not comparable. The inline info toggle
 * explains what the change can and cannot mean.
 */
export function UsageQuotaComparisonRow(props: {
  readonly comparison: QuotaTokenEfficiencyComparison;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [showExplanation, setShowExplanation] = useState(false);
  const displayOptions = useQuotaEfficiencyDisplayOptions();
  const display = formatQuotaTokenEfficiencyComparisonDisplay(
    props.comparison,
    locale,
    m,
    displayOptions,
  );

  const infoButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`About this estimate comparison`}
      accessibilityState={{ expanded: showExplanation }}
      hitSlop={10}
      onPress={() => setShowExplanation((value) => !value)}
      className="size-7 items-center justify-center rounded-full active:opacity-60"
    >
      <SymbolView
        name="info.circle"
        size={14}
        tintColorClassName={showExplanation ? "accent-icon" : "accent-icon-muted"}
      />
    </Pressable>
  );

  const explanationBox = showExplanation ? (
    <View className="rounded-xl bg-subtle px-3 py-2">
      <Text className="text-xs text-foreground-muted">{display.tooltip}</Text>
    </View>
  ) : null;

  if (display.kind === "not_comparable") {
    const reasonText =
      props.comparison.kind === "not_comparable" && props.comparison.reason === "no_previous_cycle"
        ? display.reasonText
        : gt`Not comparable: ${{ reason: display.reasonText }}`;
    return (
      <View className="gap-1.5">
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <SymbolView name="slash.circle" size={12} tintColorClassName="accent-icon-muted" />
            <Text className="min-w-0 flex-1 text-xs text-foreground-muted">{reasonText}</Text>
          </View>
          {infoButton}
        </View>
        {explanationBox}
      </View>
    );
  }

  const changeText =
    display.percentText !== null
      ? `${display.deltaText} (${display.percentText})`
      : display.deltaText;
  const sidesText = gt`${{ current: display.currentText }} vs ${{ previous: display.previousText }}`;
  const accessibilityLabel =
    display.direction === "up"
      ? gt`Estimate increased by ${{ change: changeText }}, ${{ values: sidesText }}`
      : display.direction === "down"
        ? gt`Estimate decreased by ${{ change: changeText }}, ${{ values: sidesText }}`
        : gt`Estimate unchanged, ${{ values: sidesText }}`;

  return (
    <View className="gap-1.5">
      <View className="flex-row items-center justify-between gap-2">
        <View
          accessible
          accessibilityRole="text"
          accessibilityLabel={accessibilityLabel}
          className="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-2 gap-y-1"
        >
          <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
            <SymbolView
              name={
                display.direction === "up"
                  ? "arrow.up"
                  : display.direction === "down"
                    ? "arrow.down"
                    : "minus"
              }
              size={10}
              tintColorClassName="accent-icon"
            />
            <Text className="text-xs font-t3-medium tabular-nums text-foreground" numberOfLines={1}>
              {changeText}
            </Text>
          </View>
          <Text className="text-xs tabular-nums text-foreground-muted">{sidesText}</Text>
          {display.scopeLabel !== null ? (
            <Text className="text-xs text-foreground-tertiary">{display.scopeLabel}</Text>
          ) : null}
        </View>
        {infoButton}
      </View>
      {explanationBox}
    </View>
  );
}

/**
 * Window-level token efficiency readout (`~X.XM tokens / 1%` or explicit unavailable reason)
 * with touch-friendly inline explanation toggle for mobile Limits and Account screens.
 */
export function UsageWindowEfficiencySection(props: {
  readonly entries: readonly ResolvedPoolEfficiencyEntry[];
  readonly historyState: DriverQuotaHistoryState | undefined;
  readonly hasTargets: boolean;
  readonly withTopDivider?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const displayOptions = useQuotaEfficiencyDisplayOptions();
  const [showExplanation, setShowExplanation] = useState(false);
  const entryDisplays = props.entries.map((entry) => ({
    entry,
    display: formatQuotaTokenEfficiencyDisplay(entry.efficiency, locale, m, displayOptions),
  }));

  const infoButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Explain token efficiency estimate`}
      accessibilityState={{ expanded: showExplanation }}
      hitSlop={10}
      onPress={() => setShowExplanation((value) => !value)}
      className="size-7 items-center justify-center rounded-full active:opacity-60"
    >
      <SymbolView
        name="info.circle"
        size={14}
        tintColorClassName={showExplanation ? "accent-icon" : "accent-icon-muted"}
      />
    </Pressable>
  );

  const explanationLines = [
    { id: "tooltip", text: m(QUOTA_TOKEN_EFFICIENCY_TOOLTIP), primary: true },
    ...entryDisplays.flatMap(({ entry, display }) =>
      display.kind === "estimate"
        ? [
            {
              id: `${entry.key}:cost`,
              text:
                display.spentText !== null
                  ? m(msg`Spent: ${{ spent: display.spentText }} · ${{ rate: display.rateText }}`)
                  : display.rateText,
              primary: false,
            },
          ]
        : [],
    ),
  ];
  const explanationBox = showExplanation ? (
    <View className="gap-1 rounded-xl bg-subtle px-3 py-2">
      {explanationLines.map((line) => (
        <Text
          key={line.id}
          className={
            line.primary ? "text-xs text-foreground" : "text-xs tabular-nums text-foreground-muted"
          }
        >
          {line.text}
        </Text>
      ))}
    </View>
  ) : null;

  const containerClass = cn(
    "gap-1.5",
    props.withTopDivider && "border-t border-border-subtle pt-2.5",
  );

  if (props.entries.length === 0) {
    if (!props.hasTargets) return null;

    if (props.historyState?.allDenied) {
      return (
        <View className={containerClass}>
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              <SymbolView
                name="exclamationmark.triangle"
                size={12}
                tintColorClassName="accent-icon-muted"
              />
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
                {m(msg("Diagnostics permission required for token rate."))}
              </Text>
            </View>
            {infoButton}
          </View>
          {explanationBox}
        </View>
      );
    }

    if (props.historyState?.isLoading) {
      return (
        <View className={containerClass}>
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
                {m(msg("Estimating token rate…"))}
              </Text>
            </View>
            {infoButton}
          </View>
          {explanationBox}
        </View>
      );
    }

    if (props.historyState?.hasError || props.historyState?.hasResolvedHistory) {
      return (
        <View className={containerClass}>
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1">
              <UsageQuotaEfficiencyRow
                efficiency={{ kind: "unavailable", reason: "window_unknown" }}
              />
            </View>
            {infoButton}
          </View>
          {explanationBox}
        </View>
      );
    }

    return null;
  }

  const single = props.entries[0];
  if (props.entries.length === 1 && single !== undefined && !single.showAccountLabel) {
    return (
      <View className={containerClass}>
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1">
            <UsageQuotaEfficiencyRow efficiency={single.efficiency} />
          </View>
          {infoButton}
        </View>
        {explanationBox}
        {single.comparison !== undefined ? (
          <UsageQuotaComparisonRow comparison={single.comparison} />
        ) : null}
      </View>
    );
  }

  return (
    <View className={containerClass}>
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
          <SymbolView name="chart.bar.xaxis" size={12} tintColorClassName="accent-icon" />
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {m(msg("Token burn rate"))}
          </Text>
        </View>
        {infoButton}
      </View>
      <View className="gap-1">
        {props.entries.map((entry) => (
          <View key={entry.key} className="gap-1">
            <View className="flex-row items-baseline justify-between gap-2">
              <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
                {entry.accountLabel}
              </Text>
              <View className="shrink-0">
                <EfficiencyValueText efficiency={entry.efficiency} />
              </View>
            </View>
            {entry.comparison !== undefined ? (
              <UsageQuotaComparisonRow comparison={entry.comparison} />
            ) : null}
          </View>
        ))}
      </View>
      {explanationBox}
    </View>
  );
}
