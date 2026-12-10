import { useAtomValue } from "@effect/atom-react";
import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type ProviderDriverKind,
  type QuotaTokenEfficiency,
  type QuotaTokenEfficiencyComparison,
  type UsageQuotaHistory,
} from "@t3tools/contracts";
import {
  QUOTA_TOKEN_EFFICIENCY_SO_FAR_LABEL,
  QUOTA_TOKEN_EFFICIENCY_TOOLTIP,
  formatQuotaTokenEfficiencyComparisonDisplay,
  formatQuotaTokenEfficiencyDisplay,
  type QuotaEfficiencyDisplayOptions,
  type QuotaModelTokenEfficiencyDisplay,
  type QuotaTokenEfficiencyDisplay,
} from "@t3tools/shared/usageLimitsCopy";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { environmentSession, serverEnvironment, sessionHasScope } from "../../state/server.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import type { DriverEnvironmentPair, ResolvedPoolEfficiencyEntry } from "./usageCompareState.ts";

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

/** The user's quota efficiency display preferences, read once per usage component. */
export function useQuotaEfficiencyOptions(): QuotaEfficiencyDisplayOptions {
  const scale = useAtomValue(
    preferencesAtom,
    (preferences) => preferences.usageQuotaEfficiencyScale,
  );
  const usdToIdrRate = useAtomValue(
    preferencesAtom,
    (preferences) => preferences.usageUsdToIdrRate,
  );
  return { scale, usdToIdrRate };
}

/** Muted detail under an estimate: cost recorded so far and the USD to IDR rate used. */
function EstimateDetailText(props: {
  readonly display: QuotaTokenEfficiencyDisplay | QuotaModelTokenEfficiencyDisplay;
}) {
  const theme = useTheme();
  const m = useMessages();
  if (props.display.kind !== "estimate") return null;
  return (
    <Text fontSize={11} color={theme.muted} numberOfLines={0}>
      {props.display.spentText === null
        ? props.display.rateText
        : `${m(msg({ context: "cost recorded in the quota window" })`Spent: ${{ amount: props.display.spentText }}`)} · ${props.display.rateText}`}
    </Text>
  );
}

/**
 * Fetches quota history (with window token efficiencies enabled) once per `(environmentId, driver)`
 * pair, sharing the cached `usageQuotaHistory` atom with Cycle history.
 */
export function useDriverQuotaHistories(
  pairs: readonly DriverEnvironmentPair[],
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

  const entries = useAtomValue(historyAtom);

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
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const options = useQuotaEfficiencyOptions();
  const display = formatQuotaTokenEfficiencyDisplay(props.efficiency, locale, m, options);

  if (display.kind === "estimate") {
    const valueText = props.soFar
      ? `${display.label} · ${m(QUOTA_TOKEN_EFFICIENCY_SO_FAR_LABEL)}: ${display.valueText}`
      : display.text;
    return (
      <View layout={{ gap: 1 }}>
        <Text fontSize={12} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
          {display.costText === null ? valueText : `${valueText} · ${display.costText}`}
        </Text>
        <EstimateDetailText display={display} />
      </View>
    );
  }

  return (
    <Text fontSize={12} color={theme.muted} numberOfLines={0}>
      {`${display.label} · ${display.reasonText}`}
    </Text>
  );
}

/** Compact single-line token efficiency row used inside Cycle history rows. */
export function UsageQuotaEfficiencyRow(props: {
  readonly efficiency: QuotaTokenEfficiency;
  readonly soFar?: boolean;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Icon
        name={props.efficiency.kind === "estimate" ? "chart.bar.xaxis" : "exclamationmark.triangle"}
        size={12}
        color={props.efficiency.kind === "estimate" ? theme.icon : theme.iconMuted}
      />
      <View layout={{ flex: 1 }}>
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
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [showExplanation, setShowExplanation] = useState(false);
  const options = useQuotaEfficiencyOptions();
  const display = formatQuotaTokenEfficiencyComparisonDisplay(props.comparison, locale, m, options);

  const infoButton = (
    <Pressable
      onPress={() => setShowExplanation((value) => !value)}
      layout={{ minWidth: 28, minHeight: 28, alignItems: "center", justifyContent: "center" }}
      style={showExplanation ? { background: theme.subtle, cornerRadius: 14 } : undefined}
    >
      <Icon name="info.circle" size={14} color={showExplanation ? theme.icon : theme.iconMuted} />
    </Pressable>
  );

  const explanationBox = showExplanation ? (
    <View
      layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 8, paddingBottom: 8 }}
      style={{ background: theme.subtle, cornerRadius: 12 }}
    >
      <Text fontSize={12} color={theme.muted} numberOfLines={0}>
        {display.tooltip}
      </Text>
    </View>
  ) : null;

  const rowLayout = {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  } as const;

  if (display.kind === "not_comparable") {
    const reasonText =
      props.comparison.kind === "not_comparable" && props.comparison.reason === "no_previous_cycle"
        ? display.reasonText
        : m(msg`Not comparable: ${{ reason: display.reasonText }}`);
    return (
      <View layout={{ gap: 6 }}>
        <View layout={rowLayout}>
          <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="slash.circle" size={12} color={theme.iconMuted} />
            <Text fontSize={12} color={theme.muted} numberOfLines={0} layout={{ flex: 1 }}>
              {reasonText}
            </Text>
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
  const sidesText = m(
    msg`${{ current: display.currentText }} vs ${{ previous: display.previousText }}`,
  );

  return (
    <View layout={{ gap: 6 }}>
      <View layout={rowLayout}>
        <View
          layout={{
            flex: 1,
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingLeft: 8,
              paddingRight: 8,
              paddingTop: 2,
              paddingBottom: 2,
            }}
            style={{ background: theme.subtle, cornerRadius: 999 }}
          >
            <Icon
              name={
                display.direction === "up"
                  ? "arrow.up"
                  : display.direction === "down"
                    ? "arrow.down"
                    : "minus"
              }
              size={10}
              color={theme.icon}
            />
            <Text fontSize={12} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
              {changeText}
            </Text>
          </View>
          <Text fontSize={12} color={theme.muted} numberOfLines={0}>
            {sidesText}
          </Text>
          {display.scopeLabel !== null ? (
            <Text fontSize={12} color={theme.tertiary} numberOfLines={0}>
              {display.scopeLabel}
            </Text>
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
 * with touch-friendly inline explanation toggle for Nitro Limits and Account screens.
 */
export function UsageWindowEfficiencySection(props: {
  readonly entries: readonly ResolvedPoolEfficiencyEntry[];
  readonly historyState: DriverQuotaHistoryState | undefined;
  readonly hasTargets: boolean;
  readonly withTopDivider?: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [showExplanation, setShowExplanation] = useState(false);

  const infoButton = (
    <Pressable
      onPress={() => setShowExplanation((value) => !value)}
      layout={{ minWidth: 28, minHeight: 28, alignItems: "center", justifyContent: "center" }}
      style={showExplanation ? { background: theme.subtle, cornerRadius: 14 } : undefined}
    >
      <Icon name="info.circle" size={14} color={showExplanation ? theme.icon : theme.iconMuted} />
    </Pressable>
  );

  const explanationBox = showExplanation ? (
    <View
      layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 8, paddingBottom: 8 }}
      style={{ background: theme.subtle, cornerRadius: 12 }}
    >
      <Text fontSize={12} color={theme.muted} numberOfLines={0}>
        {m(QUOTA_TOKEN_EFFICIENCY_TOOLTIP)}
      </Text>
    </View>
  ) : null;

  const divider = props.withTopDivider ? (
    <View layout={{ height: 1, marginBottom: 4 }} style={{ background: theme.separator }} />
  ) : null;

  if (props.entries.length === 0) {
    if (!props.hasTargets) return null;

    if (props.historyState?.allDenied) {
      return (
        <View layout={{ gap: 6 }}>
          {divider}
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="exclamationmark.triangle" size={12} color={theme.iconMuted} />
              <Text fontSize={12} color={theme.muted} numberOfLines={0} layout={{ flex: 1 }}>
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
        <View layout={{ gap: 6 }}>
          {divider}
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="clock" size={12} color={theme.iconMuted} />
              <Text fontSize={12} color={theme.muted} numberOfLines={0} layout={{ flex: 1 }}>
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
        <View layout={{ gap: 6 }}>
          {divider}
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1 }}>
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
      <View layout={{ gap: 6 }}>
        {divider}
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View layout={{ flex: 1 }}>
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
    <View layout={{ gap: 6 }}>
      {divider}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="chart.bar.xaxis" size={12} color={theme.icon} />
          <Text fontSize={12} fontWeight="medium" color={theme.muted}>
            {m(msg("Token burn rate"))}
          </Text>
        </View>
        {infoButton}
      </View>
      <View layout={{ gap: 4 }}>
        {props.entries.map((entry) => (
          <View key={entry.key} layout={{ gap: 4 }}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text fontSize={12} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
                {entry.accountLabel}
              </Text>
              <EfficiencyValueText efficiency={entry.efficiency} />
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
