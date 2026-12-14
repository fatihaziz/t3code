import { toggleUsageProvider } from "@t3tools/client-runtime/state/usage";
import { useAtomValue } from "@effect/atom-react";
import { usageProgress } from "@t3tools/client-runtime/state/usage-progress";
import {
  type EnvironmentId,
  type UsageProviderKind,
  type UsageQuotaEfficiencyScale,
} from "@t3tools/contracts";
import { computeMetricDelta, type UsageComparisonSummary } from "@t3tools/shared/usageCompare";
import {
  enumerateDays,
  enumerateHourStarts,
  formatCount,
  formatDayShort,
  formatHourShort,
  formatPercent,
  formatTokens,
  formatUsd,
  makeWindow,
} from "@t3tools/shared/usageFormat";
import { usageSourceMessages } from "@t3tools/shared/usageFormatCopy";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { collectExternalUsageLinks } from "@t3tools/shared/usageLimitsCopy";
import { isModelCostUnknown, type DailyTotals, type MergedUsage } from "@t3tools/shared/usageMerge";
import { msg, part, plural, type Msg } from "gt-i18n";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform } from "nitro-ui-core";
import { useNavigation } from "nitro-ui-navigation";
import { createListDataSource, List, type ListRenderers, Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { useUsage } from "../../state/usage.ts";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { filterMenu, NavigationBar } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { formatBaselineTotalText, UsageCompareControls } from "./UsageCompareControls.tsx";
import { UsageDeltaBadge } from "./UsageDeltaBadge.tsx";
import {
  ManageUsage,
  selectPresentations,
  UsageLimitsSection,
  useRefreshLimits,
} from "./UsageLimits.tsx";
import { buildChartDays, type UsageChartMetric } from "./usageChartData.ts";
import {
  buildCompareTotalsCells,
  formatDeltaValueSummary,
  resolveUsageSummaryTimeBounds,
  type ComparePreset,
} from "./usageCompareState.ts";
import { UsageDailyChart } from "./UsageDailyChart.tsx";
import { useProviderColors, useUsageMixColors } from "./usageColors.ts";
import { toggleUsageEnvironment } from "./usageEnvironmentSelection.ts";
import { PROVIDER_ORDER, PROVIDER_LABEL } from "./usageProviders.ts";
import {
  ModelTokenEfficiencyLine,
  ProviderWindowEfficiencyLines,
  useTokensViewQuotaHistory,
  type TokensViewQuotaHistory,
} from "./UsageTokensQuotaEfficiency.tsx";
import { useNitroCompareControls, useUsageComparison } from "./useUsageComparison.ts";
import { useSafeArea } from "../../ui/safeArea.ts";

interface TokensViewEfficiency {
  readonly current: TokensViewQuotaHistory;
  readonly baseline: TokensViewQuotaHistory | undefined;
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
}

type UsageView = UsageChartMetric | "limits";
const VIEW_OPTIONS = [
  { value: "cost", label: msg({ context: "usage view tab" })`Cost` },
  { value: "tokens", label: msg({ context: "usage view tab" })`Tokens` },
  { value: "limits", label: msg({ context: "usage view tab, subscription limits" })`Limits` },
] as const satisfies readonly { value: UsageView; label: string | Msg }[];

const WINDOW_OPTIONS = [
  { value: 1, label: msg({ context: "short label for the past 24 hours" })`24h` },
  { value: 7, label: msg({ context: "short label for the past 7 days" })`7d` },
  { value: 30, label: msg({ context: "short label for the past 30 days" })`30d` },
  { value: 90, label: msg({ context: "short label for the past 90 days" })`90d` },
] as const;

const SCALE_OPTIONS = [
  { value: "per_1_percent", label: msg({ context: "quota efficiency per one percent" })`/ 1%` },
  {
    value: "per_100_percent",
    label: msg({ context: "quota efficiency restated over the whole quota" })`/ 100%`,
  },
] as const satisfies readonly { value: UsageQuotaEfficiencyScale; label: string | Msg }[];

const CHART_HEIGHT = 180;
const providerLabel = (provider: UsageProviderKind) => PROVIDER_LABEL[provider];

type Blocks = { block: { readonly node: ReactNode } };
const renderers: ListRenderers<Blocks> = { block: ({ item }) => item.data.node };

function useIsFocused(): boolean {
  const navigation = useNavigation();
  return useSyncExternalStore(
    (onChange) => {
      const offFocus = navigation.addListener("focus", onChange);
      const offBlur = navigation.addListener("blur", onChange);
      return () => {
        offFocus();
        offBlur();
      };
    },
    () => navigation.isFocused(),
  );
}

export function UsageScreen() {
  const theme = useTheme();
  const m = useMessages();
  const formattingLocale = useFormattingLocale();
  const viewOptions = VIEW_OPTIONS.map((option) => ({ ...option, label: m(option.label) }));
  const windowOptions = WINDOW_OPTIONS.map((option) => ({ ...option, label: m(option.label) }));
  const scaleOptions = SCALE_OPTIONS.map((option) => ({ ...option, label: m(option.label) }));
  const efficiencyScale = useAtomValue(
    preferencesAtom,
    (preferences) => preferences.usageQuotaEfficiencyScale,
  );
  const insets = useSafeArea("left", "right", "bottom");
  const [view, setView] = useState<UsageView>("limits");
  const [windowSelection, setWindowSelection] = useState(() => ({
    days: 30,
    window: makeWindow(30),
  }));
  const { days: windowDays, window } = windowSelection;
  const isPast24Hours = windowDays === 1;
  const [hiddenProviders, setHiddenProviders] = useState<ReadonlySet<UsageProviderKind>>(
    () => new Set(),
  );
  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =
    useState<ReadonlySet<EnvironmentId> | null>(null);
  const showingLimits = view === "limits";
  const singleUsage = useUsage(window, selectedEnvironmentIds, hiddenProviders);
  const compareControls = useNitroCompareControls();
  const comparison = useUsageComparison({
    state: compareControls.state,
    nowMs: compareControls.nowMs,
    timeZone: compareControls.timeZone,
    selectedEnvironmentIds,
    hiddenProviders,
    load: !showingLimits,
    idleWindow: window,
  });

  const isComparing = comparison.active;
  const environments = isComparing ? comparison.environmentsA : singleUsage.environments;
  const selectedEnvironments = isComparing
    ? comparison.environmentsA
    : singleUsage.selectedEnvironments;
  const isPending = isComparing ? comparison.isPending : singleUsage.isPending;
  const shownWindows = comparison.shown?.windows ?? comparison.windows;
  const merged = isComparing
    ? (comparison.shown?.currentMerged ?? comparison.currentOnlyMerged ?? singleUsage.merged)
    : singleUsage.merged;
  const baselineMerged = isComparing ? (comparison.shown?.baselineMerged ?? null) : null;
  const activeComparison = isComparing ? (comparison.shown?.comparison ?? null) : null;
  const comparableBaselineMerged =
    isComparing && (comparison.shown?.hasComparableEnvironments ?? false) ? baselineMerged : null;

  const isFocused = useIsFocused();
  const limits = useRefreshLimits(selectedEnvironmentIds, isFocused && showingLimits);
  const sourceMessages = usageSourceMessages(
    (isComparing
      ? [...comparison.environmentsA, ...comparison.environmentsB]
      : singleUsage.selectedEnvironments
    ).flatMap((environment) => environment.summary?.sources ?? []),
    m,
  );
  const canReadDiagnostics = selectedEnvironments.some(
    (environment) => environment.canReadDiagnostics,
  );
  const metric: UsageChartMetric = view === "tokens" ? "tokens" : "cost";

  const [refreshingUsage, setRefreshingUsage] = useState(false);
  const refreshingRef = useRef(false);
  const progress = usageProgress(
    isComparing ? [...comparison.environmentsA, ...comparison.environmentsB] : selectedEnvironments,
    {
      refreshing: refreshingUsage,
      providerLabel,
    },
    m,
  );

  const selectWindow = (days: number) => {
    setWindowSelection({ days, window: makeWindow(days, undefined, days === 1 ? "hour" : "day") });
    if (isComparing) {
      const nextPreset: ComparePreset =
        days === 1 ? "today" : days === 7 ? "7d" : days === 30 ? "30d" : "90d";
      compareControls.setState((prev) => ({ ...prev, preset: nextPreset }));
    }
  };
  const refreshWindow = () => {
    if (refreshingRef.current) return;
    const nextWindow = makeWindow(windowDays, undefined, isPast24Hours ? "hour" : "day");
    if (
      !isComparing &&
      (nextWindow.sinceDay !== window.sinceDay ||
        nextWindow.untilDay !== window.untilDay ||
        nextWindow.sinceTime !== window.sinceTime ||
        nextWindow.untilTime !== window.untilTime)
    ) {
      setWindowSelection({ days: windowDays, window: nextWindow });
    }
    refreshingRef.current = true;
    setRefreshingUsage(true);
    const work = isComparing ? comparison.refresh() : singleUsage.refresh(nextWindow);
    void work.finally(() => {
      refreshingRef.current = false;
      setRefreshingUsage(false);
    });
  };

  const activeWindowInput = isComparing && shownWindows ? shownWindows.current.input : window;
  const activeIsHourly = activeWindowInput.resolution === "hour";
  const toChartTotals = (source: MergedUsage, hourly: boolean): readonly DailyTotals[] =>
    hourly
      ? source.hourly.map((hour) => ({
          day: hour.hourStart,
          costUsd: hour.costUsd,
          totalTokens: hour.totalTokens,
          byProvider: hour.byProvider,
        }))
      : source.daily;
  const chartDays =
    activeIsHourly &&
    activeWindowInput.sinceTime !== undefined &&
    activeWindowInput.untilTime !== undefined
      ? enumerateHourStarts(activeWindowInput.sinceTime, activeWindowInput.untilTime)
      : enumerateDays(activeWindowInput.sinceDay, activeWindowInput.untilDay);
  const chartTotals: readonly DailyTotals[] = toChartTotals(merged, activeIsHourly);
  const baselineWindowInput =
    isComparing && shownWindows && comparableBaselineMerged ? shownWindows.baseline.input : null;
  const baselineIsHourly = baselineWindowInput?.resolution === "hour";
  const baselineChartDays = baselineWindowInput
    ? baselineIsHourly &&
      baselineWindowInput.sinceTime !== undefined &&
      baselineWindowInput.untilTime !== undefined
      ? enumerateHourStarts(baselineWindowInput.sinceTime, baselineWindowInput.untilTime)
      : enumerateDays(baselineWindowInput.sinceDay, baselineWindowInput.untilDay)
    : undefined;
  const baselineChartTotals =
    comparableBaselineMerged && baselineWindowInput
      ? toChartTotals(comparableBaselineMerged, Boolean(baselineIsHourly))
      : undefined;

  const tokensQuotaActive = view === "tokens" && isFocused;
  const quotaEnvironmentIds = selectedEnvironments
    .filter((environment) => environment.canReadDiagnostics)
    .map((environment) => environment.environmentId);
  const currentQuotaHistory = useTokensViewQuotaHistory({
    environmentIds: quotaEnvironmentIds,
    bounds: resolveUsageSummaryTimeBounds(activeWindowInput),
    active: tokensQuotaActive,
  });
  const baselineQuotaHistory = useTokensViewQuotaHistory({
    environmentIds: quotaEnvironmentIds,
    bounds: baselineWindowInput ? resolveUsageSummaryTimeBounds(baselineWindowInput) : null,
    active: tokensQuotaActive && baselineWindowInput !== null,
  });
  const tokensEfficiency: TokensViewEfficiency | null =
    view === "tokens"
      ? {
          current: currentQuotaHistory,
          baseline: baselineWindowInput ? baselineQuotaHistory : undefined,
          environmentLabels: new Map(
            selectedEnvironments.map(
              (environment) => [environment.environmentId, environment.label] as const,
            ),
          ),
        }
      : null;

  const showEnvironmentFilter = environments.length > 1 || selectedEnvironmentIds !== null;
  const selectEnvironment = (id: EnvironmentId | null) =>
    setSelectedEnvironmentIds((selected) =>
      id === null ? null : toggleUsageEnvironment(selected, environments, id),
    );

  const environmentFilter = {
    items: [
      {
        id: "all",
        title: m(msg("All environments")),
        group: m(msg("Environments")),
        on: selectedEnvironmentIds === null,
      },
      ...environments.map((environment) => ({
        id: `environment:${environment.environmentId}`,
        title: environment.label,
        group: m(msg("Environments")),
        on: selectedEnvironmentIds?.has(environment.environmentId) ?? false,
      })),
    ],
    select: (id: string) => {
      const environment = environments.find((entry) => `environment:${entry.environmentId}` === id);
      if (id !== "all" && !environment) return false;
      selectEnvironment(environment?.environmentId ?? null);
      return true;
    },
  };
  const providerFilter = {
    items: [null, ...PROVIDER_ORDER].map((provider) => ({
      id: `provider:${provider ?? "all"}`,
      title: provider === null ? m(msg("All providers")) : PROVIDER_LABEL[provider],
      group: m(msg("Providers")),
      on: provider === null ? hiddenProviders.size === 0 : !hiddenProviders.has(provider),
    })),
    select: (id: string) => {
      const provider = PROVIDER_ORDER.find((entry) => `provider:${entry}` === id);
      if (id !== "provider:all" && !provider) return false;
      setHiddenProviders((hidden) => toggleUsageProvider(hidden, provider ?? null));
      return true;
    },
  };

  const filters = [
    ...(showEnvironmentFilter ? [environmentFilter] : []),
    ...(!showingLimits && environments.length > 0 ? [providerFilter] : []),
  ];

  const blocks: { key: string; node: ReactNode }[] = [];
  const add = (key: string, node: ReactNode) => blocks.push({ key, node });
  const muted = (key: string, text: string) =>
    add(
      key,
      <Text
        fontSize={16}
        color={theme.secondary}
        textAlign="center"
        numberOfLines={0}
        layout={{ paddingTop: 64, paddingBottom: 64 }}
      >
        {text}
      </Text>,
    );

  add("view", <SegmentedControl options={viewOptions} selected={view} onSelect={setView} />);

  if (view === "limits" || view === "tokens") {
    add(
      "efficiency-scale",
      <SegmentedControl
        options={scaleOptions}
        selected={efficiencyScale}
        onSelect={(scale) => void savePreferences({ usageQuotaEfficiencyScale: scale })}
        compact
      />,
    );
  }

  if (showingLimits) {
    add(
      "limits",
      <UsageLimitsSection
        now={limits.now}
        failedLabels={limits.failedLabels}
        selectedEnvironmentIds={selectedEnvironmentIds}
      />,
    );
  } else {
    add(
      "window",
      <SegmentedControl
        options={windowOptions}
        selected={windowDays}
        onSelect={selectWindow}
        compact
      />,
    );
    add(
      "compare",
      <UsageCompareControls
        state={compareControls.state}
        onChange={(next) => {
          compareControls.setState(next);
          if (next.preset === "7d" || next.preset === "30d" || next.preset === "90d") {
            const days = Number(next.preset.slice(0, -1));
            setWindowSelection({ days, window: makeWindow(days) });
          }
        }}
        todayDay={comparison.todayDay}
        windows={shownWindows}
        evaluated={comparison.shown}
        fullYesterdayMerged={comparison.fullYesterdayMerged}
        metric={metric}
        locale={formattingLocale}
        showingKept={comparison.showingKept}
        baselineLoading={comparison.baselineLoading}
      />,
    );
    if (!hiddenProviders.has("codex"))
      add("chatgpt", <ChatGptUsageSummary selectedEnvironmentIds={selectedEnvironmentIds} />);
    if (merged.duplicateSources.length > 0) {
      add(
        "duplicates",
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(
            msg`Counted once across environments sharing a transcript directory: ${{ sources: merged.duplicateSources.join(", ") }}`,
          )}
        </Text>,
      );
    }
    if (isPending) {
      muted("pending", m(msg("Scanning provider transcripts…")));
    } else if (selectedEnvironments.length === 0) {
      muted(
        "none",
        environments.length === 0
          ? m(msg("Connect an environment to see usage."))
          : m(msg("Select an environment to see usage.")),
      );
    } else if (!canReadDiagnostics) {
      add(
        "denied",
        <View layout={{ gap: 8, paddingTop: 64, paddingBottom: 64 }}>
          {selectedEnvironments.map((environment) => (
            <Text
              key={environment.environmentId}
              fontSize={16}
              color={theme.secondary}
              textAlign="center"
              numberOfLines={0}
            >
              {`${selectedEnvironments.length > 1 ? `${environment.label}: ` : ""}${environment.error ?? ""}`}
            </Text>
          ))}
        </View>,
      );
    } else {
      for (const message of sourceMessages) {
        add(
          `source:${message}`,
          <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
            {message}
          </Text>,
        );
      }
      const dim = (node: ReactNode) => (
        <View style={{ opacity: progress.dimmed ? 0.5 : 1 }}>{node}</View>
      );
      add(
        "chart",
        dim(
          <ChartCard
            merged={merged}
            baselineMerged={comparableBaselineMerged}
            comparison={activeComparison}
            days={chartDays}
            daily={chartTotals}
            baselineDays={baselineChartDays}
            baselineDaily={baselineChartTotals}
            metric={metric}
            isPast24Hours={activeIsHourly}
            sinceDay={activeWindowInput.sinceDay}
            untilDay={activeWindowInput.untilDay}
            timeZone={activeWindowInput.timeZone}
            progressLabel={progress.label}
          />,
        ),
      );
      if (merged.providers.length > 0 || (activeComparison?.providers.length ?? 0) > 0) {
        add(
          "providers",
          dim(
            <ProviderSection
              merged={merged}
              comparison={activeComparison}
              metric={metric}
              tokensEfficiency={tokensEfficiency}
            />,
          ),
        );
      }
      add(
        "totals",
        dim(
          <TotalsSection
            merged={merged}
            baselineMerged={comparableBaselineMerged}
            comparison={activeComparison}
            isPast24Hours={activeIsHourly}
          />,
        ),
      );
      if (merged.costUsd > 0) add("cost", dim(<CostSection merged={merged} />));
      if (merged.models.length > 0 || (activeComparison?.models.length ?? 0) > 0) {
        add(
          "models",
          dim(
            <ModelsSection
              merged={merged}
              comparison={activeComparison}
              metric={metric}
              tokensEfficiency={tokensEfficiency}
            />,
          ),
        );
      }
    }
  }

  const [rows] = useState(() => createListDataSource<Blocks>());
  // The native List owns its rows outside React.
  useEffect(() => {
    rows.replaceData(
      blocks.map((block) => ({ type: "block", key: block.key, data: { node: block.node } })),
    );
  });

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg({ context: "screen title" })`Usage`) }}
        railCompose
        {...(filters.length > 0 ? { filters: filterMenu(filters) } : {})}
      />
      <List
        dataSource={rows}
        renderers={renderers}
        estimatedItemSize={120}
        showsVerticalScrollIndicator={false}
        contentPadding={{
          left: insets.left + 20,
          right: insets.right + 20,
          top: 8,
          bottom: Platform.OS === "android" ? insets.bottom + 88 : 18,
        }}
        layout={{ flex: 1 }}
        {...(showingLimits || canReadDiagnostics
          ? {
              refreshControl: {
                refreshing: showingLimits ? limits.refreshing : refreshingUsage,
                onRefresh: showingLimits ? () => void limits.refresh() : refreshWindow,
              },
            }
          : {})}
      />
    </View>
  );
}

function SectionCard(props: { readonly title?: string; readonly children: ReactNode }) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 8, paddingTop: 12 }}>
      {props.title === undefined ? null : (
        <Text fontSize={15} color={theme.secondary} layout={{ paddingLeft: 20 }}>
          {props.title}
        </Text>
      )}
      <View
        layout={{ overflow: "hidden" }}
        style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
      >
        {props.children}
      </View>
    </View>
  );
}

function Hairline() {
  const theme = useTheme();
  return <View layout={{ height: 1 }} style={{ background: theme.separator }} />;
}

function Dot(props: { readonly color: string; readonly size: number; readonly square?: boolean }) {
  return (
    <View
      layout={{ width: props.size, height: props.size }}
      style={{
        background: props.color,
        cornerRadius: props.square === true ? 2 : props.size / 2,
      }}
    />
  );
}

function ChatGptUsageSummary(props: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}) {
  const theme = useTheme();
  const m = useMessages();
  const colors = useProviderColors();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const usage = collectExternalUsageLinks(
    selectPresentations(presentations, props.selectedEnvironmentIds),
    m,
  ).find((link) => link.url === CHATGPT_USAGE_URL);
  if (!usage) return null;
  return (
    <View layout={{ gap: 4 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Dot color={colors.codex} size={10} />
        <Text fontSize={14} color={theme.foreground} layout={{ flex: 1 }}>
          {m(msg("ChatGPT shared usage"))}
        </Text>
        <ManageUsage url={usage.url} />
      </View>
      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
        {m(
          msg`${{ accounts: usage.accounts.join(", ") }}. Open ChatGPT with the account you connected.`,
        )}
      </Text>
    </View>
  );
}

function UsageSummary(props: {
  readonly merged: MergedUsage;
  readonly baselineMerged?: MergedUsage | null | undefined;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly metric: UsageChartMetric;
}) {
  const { merged, metric, comparison, baselineMerged } = props;
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const heroDelta = comparison
    ? metric === "cost"
      ? comparison.costUsd
      : comparison.totalTokens
    : null;
  const unavailableLabel = m(msg({ context: "unavailable baseline delta badge" })`Unavailable`);
  const unpricedLabel = m(msg({ context: "unpriced model delta badge" })`Unpriced`);
  const baselineText =
    comparison && baselineMerged
      ? formatBaselineTotalText({ comparison, metric, locale, unavailableLabel, unpricedLabel })
      : null;

  return (
    <View layout={{ gap: 4 }}>
      <Text fontSize={14} color={theme.secondary}>
        {metric === "cost" ? m(msg("Raw token cost")) : m(msg("Processed tokens"))}
      </Text>
      <Text fontSize={36} fontWeight="bold" color={theme.foreground}>
        {metric === "cost"
          ? heroDelta?.state === "unpriced" && heroDelta.current === null
            ? unpricedLabel
            : `${formatUsd(merged.costUsd, locale)}*`
          : formatTokens(merged.totalTokens, locale)}
      </Text>
      {heroDelta ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <UsageDeltaBadge delta={heroDelta} locale={locale} showAbsolute />
          {baselineText ? (
            <Text fontSize={12} color={theme.secondary}>
              {m(msg`vs ${{ baseline: baselineText }} baseline`)}
            </Text>
          ) : null}
        </View>
      ) : null}
      <Text fontSize={14} color={theme.secondary}>
        {metric === "cost"
          ? m(msg("* if billed at full API rate"))
          : m(
              msg`${plural({ count: merged.sessions }, { one: part`Across ${{ sessions: formatCount(merged.sessions, locale) }} session`, other: part`Across ${{ sessions: formatCount(merged.sessions, locale) }} sessions` })}`,
            )}
      </Text>
    </View>
  );
}

function ChartCard(props: {
  readonly merged: MergedUsage;
  readonly baselineMerged?: MergedUsage | null | undefined;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly days: readonly string[];
  readonly daily: readonly DailyTotals[];
  readonly baselineDays?: readonly string[] | undefined;
  readonly baselineDaily?: readonly DailyTotals[] | undefined;
  readonly metric: UsageChartMetric;
  readonly isPast24Hours: boolean;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly timeZone: string;
  readonly progressLabel: string | null;
}) {
  const theme = useTheme();
  const m = useMessages();
  const colors = useProviderColors();
  const locale = useFormattingLocale();
  const isComparing = props.baselineDaily !== undefined && props.baselineDays !== undefined;
  const chartScopeKey = `${props.sinceDay}:${props.untilDay}:${props.baselineDays?.length ?? 0}:${props.metric}`;
  const [bucketPick, setBucketPick] = useState<{
    readonly key: string;
    readonly index: number | null;
  }>({ key: chartScopeKey, index: null });
  const scrubIndex = bucketPick.key === chartScopeKey ? bucketPick.index : null;
  const setScrubIndex = (index: number | null) => setBucketPick({ key: chartScopeKey, index });

  const hasActivity =
    props.daily.some((period) => period.totalTokens > 0) ||
    (props.baselineDaily?.some((period) => period.totalTokens > 0) ?? false);
  const axisLabel = (index: number, day: string) =>
    props.isPast24Hours
      ? formatHourShort(props.days[index] ?? "", props.timeZone)
      : formatDayShort(day, locale);
  const formatBucketDay = (dayKey: string) =>
    props.isPast24Hours ? formatHourShort(dayKey, props.timeZone) : formatDayShort(dayKey, locale);
  const formatMetricValue = (value: number) =>
    props.metric === "cost" ? formatUsd(value, locale) : formatTokens(value, locale);

  const chartDays = buildChartDays(props.days, props.daily, props.metric);
  const scrubbed =
    scrubIndex !== null && scrubIndex >= 0 && scrubIndex < chartDays.length
      ? chartDays[scrubIndex]!
      : null;

  const bucketTotalFor = (dayKey: string | undefined, list: readonly DailyTotals[] | undefined) => {
    if (!dayKey || !list) return null;
    const entry = list.find((item) => item.day === dayKey);
    if (!entry) return 0;
    return props.metric === "cost" ? entry.costUsd : entry.totalTokens;
  };
  const selectedDayA = scrubIndex !== null ? props.days[scrubIndex] : undefined;
  const selectedDayB =
    scrubIndex !== null && props.baselineDays ? props.baselineDays[scrubIndex] : undefined;
  const selectedValueA = bucketTotalFor(selectedDayA, props.daily);
  const selectedValueB = bucketTotalFor(selectedDayB, props.baselineDaily);
  const selectedDelta =
    isComparing && scrubIndex !== null
      ? computeMetricDelta(
          selectedValueA,
          selectedValueB,
          props.metric === "cost" ? "currency" : "tokens",
          { unavailable: selectedValueB === null },
        )
      : null;

  const deltaLabels = {
    newLabel: m(msg({ context: "new baseline delta badge" })`New`),
    unavailableLabel: m(msg({ context: "unavailable baseline delta badge" })`Unavailable`),
    unpricedLabel: m(msg({ context: "unpriced model delta badge" })`Unpriced`),
    perDaySuffix: (value: string) => m(msg`${{ value }}/d`),
  };
  const heroDelta = props.comparison
    ? props.metric === "cost"
      ? props.comparison.costUsd
      : props.comparison.totalTokens
    : null;

  const summaryStrip =
    isComparing && props.comparison
      ? scrubIndex !== null
        ? {
            title: m(
              msg`Baseline (${{
                day: selectedDayB ? formatBucketDay(selectedDayB) : m(msg`None`),
              }})`,
            ),
            valueText:
              selectedValueB !== null ? formatMetricValue(selectedValueB) : m(msg`Unavailable`),
            deltaText: selectedDelta
              ? formatDeltaValueSummary(selectedDelta, locale, deltaLabels)
              : undefined,
          }
        : {
            title: m(
              msg`Baseline: ${{
                start: formatDayShort(props.comparison.windows.baseline.sinceDay, locale),
              }} - ${{
                end: formatDayShort(props.comparison.windows.baseline.untilDay, locale),
              }}`,
            ),
            valueText: formatBaselineTotalText({
              comparison: props.comparison,
              metric: props.metric,
              locale,
              unavailableLabel: deltaLabels.unavailableLabel,
              unpricedLabel: deltaLabels.unpricedLabel,
            }),
            deltaText: heroDelta
              ? formatDeltaValueSummary(heroDelta, locale, deltaLabels)
              : undefined,
          }
      : undefined;

  return (
    <View
      layout={{ gap: 16, padding: 16 }}
      style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
    >
      <View layout={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View layout={{ flex: 1 }}>
          {isComparing && scrubIndex !== null ? (
            <View layout={{ gap: 4 }}>
              <View
                layout={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text fontSize={14} color={theme.secondary}>
                  {m(
                    msg`${{
                      dayA: selectedDayA ? formatBucketDay(selectedDayA) : m(msg`None`),
                    }} vs ${{
                      dayB: selectedDayB ? formatBucketDay(selectedDayB) : m(msg`None`),
                    }}`,
                  )}
                </Text>
                {selectedDelta ? (
                  <UsageDeltaBadge delta={selectedDelta} locale={locale} compact />
                ) : null}
              </View>
              <View layout={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
                <Text fontSize={28} fontWeight="bold" color={theme.foreground}>
                  {selectedValueA !== null ? formatMetricValue(selectedValueA) : m(msg`None`)}
                </Text>
                <Text fontSize={14} color={theme.secondary}>
                  {selectedValueB !== null
                    ? m(msg`vs ${{ baseline: formatMetricValue(selectedValueB) }}`)
                    : m(msg`No matching baseline`)}
                </Text>
              </View>
            </View>
          ) : scrubbed !== null ? (
            <View layout={{ gap: 2 }}>
              <Text fontSize={14} color={theme.secondary}>
                {axisLabel(scrubIndex!, scrubbed.day)}
              </Text>
              <Text fontSize={36} fontWeight="bold" color={theme.foreground}>
                {props.metric === "cost"
                  ? formatUsd(scrubbed.total, locale)
                  : formatTokens(scrubbed.total, locale)}
              </Text>
              <Text fontSize={14} color={theme.secondary} numberOfLines={1} iosRenderer="label">
                {scrubbed.values.length > 0
                  ? scrubbed.values
                      .map(
                        (entry) =>
                          `${PROVIDER_LABEL[entry.provider]} ${
                            props.metric === "cost"
                              ? formatUsd(entry.value, locale)
                              : formatTokens(entry.value, locale)
                          }`,
                      )
                      .join(" · ")
                  : m(msg("No activity in this window."))}
              </Text>
            </View>
          ) : (
            <UsageSummary
              merged={props.merged}
              baselineMerged={props.baselineMerged}
              comparison={props.comparison}
              metric={props.metric}
            />
          )}
        </View>
        {props.progressLabel === null ? null : (
          <Text
            fontSize={14}
            color={theme.working}
            numberOfLines={1}
            iosRenderer="label"
            layout={{ maxWidth: 180 }}
          >
            {props.progressLabel}
          </Text>
        )}
      </View>
      {hasActivity ? (
        <UsageDailyChart
          days={props.days}
          daily={props.daily}
          baselineDays={props.baselineDays}
          baselineDaily={props.baselineDaily}
          summaryStrip={summaryStrip}
          metric={props.metric}
          height={CHART_HEIGHT}
          onSelectIndex={setScrubIndex}
        />
      ) : (
        <View layout={{ height: CHART_HEIGHT, justifyContent: "center", alignItems: "center" }}>
          <Text fontSize={16} color={theme.secondary}>
            {m(msg("No activity in this window."))}
          </Text>
        </View>
      )}
      <View layout={{ gap: 8 }}>
        <View layout={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text fontSize={12} color={theme.tertiary}>
            {axisLabel(0, props.sinceDay)}
          </Text>
          <Text fontSize={12} color={theme.tertiary}>
            {axisLabel(props.days.length - 1, props.untilDay)}
          </Text>
        </View>
        <View
          layout={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            columnGap: 16,
            rowGap: 4,
          }}
        >
          {props.merged.providers.map((provider) => (
            <View
              key={provider.provider}
              layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}
            >
              <Dot color={colors[provider.provider]} size={8} />
              <Text fontSize={12} color={theme.secondary}>
                {PROVIDER_LABEL[provider.provider]}
              </Text>
            </View>
          ))}
          {isComparing ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Dot color={theme.tertiary} size={8} square />
              <Text fontSize={12} color={theme.secondary}>
                {m(msg`Baseline`)}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function ShareBar(props: { readonly share: number; readonly color: string }) {
  const theme = useTheme();
  return (
    <View
      layout={{ height: 4, flexDirection: "row", overflow: "hidden" }}
      style={{ background: theme.subtle, cornerRadius: 2 }}
    >
      <View layout={{ flex: props.share }} style={{ background: props.color, cornerRadius: 2 }} />
      <View layout={{ flex: 1 - props.share }} />
    </View>
  );
}

function ProviderSection(props: {
  readonly merged: MergedUsage;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly metric: UsageChartMetric;
  readonly tokensEfficiency: TokensViewEfficiency | null;
}) {
  const { merged, comparison, metric, tokensEfficiency } = props;
  const theme = useTheme();
  const m = useMessages();
  const colors = useProviderColors();
  const locale = useFormattingLocale();
  if (comparison && comparison.providers.length > 0 && comparison.costUsd.state !== "unavailable") {
    const ordered = [...comparison.providers].sort((a, b) =>
      metric === "cost"
        ? (b.current?.costUsd ?? 0) - (a.current?.costUsd ?? 0) ||
          (b.baseline?.costUsd ?? 0) - (a.baseline?.costUsd ?? 0)
        : (b.current?.totalTokens ?? 0) - (a.current?.totalTokens ?? 0) ||
          (b.baseline?.totalTokens ?? 0) - (a.baseline?.totalTokens ?? 0),
    );
    const unpricedLabel = m(msg({ context: "unpriced model delta badge" })`Unpriced`);
    const unavailableLabel = m(msg({ context: "unavailable baseline delta badge" })`Unavailable`);
    return (
      <SectionCard title={m(msg("Providers"))}>
        {ordered.map((entry, index) => {
          const share =
            metric === "cost" ? (entry.current?.costShare ?? 0) : (entry.current?.tokenShare ?? 0);
          const currentVal =
            metric === "cost" ? (entry.current?.costUsd ?? 0) : (entry.current?.totalTokens ?? 0);
          const baseVal =
            metric === "cost" ? (entry.baseline?.costUsd ?? 0) : (entry.baseline?.totalTokens ?? 0);
          const delta = metric === "cost" ? entry.cost : entry.tokens;
          const currentUnpriced =
            metric === "cost" && delta.state === "unpriced" && delta.current === null;
          const baselineUnpriced =
            metric === "cost" && delta.state === "unpriced" && delta.baseline === null;
          const baseUnavailable = delta.state === "unavailable" && delta.baseline === null;
          const currentFormatted =
            metric === "cost"
              ? currentUnpriced
                ? unpricedLabel
                : formatUsd(currentVal, locale)
              : formatTokens(currentVal, locale);
          const baseFormatted =
            metric === "cost"
              ? baselineUnpriced
                ? unpricedLabel
                : baseUnavailable
                  ? unavailableLabel
                  : formatUsd(baseVal, locale)
              : baseUnavailable
                ? unavailableLabel
                : formatTokens(baseVal, locale);
          return (
            <View key={entry.provider}>
              {index > 0 ? <Hairline /> : null}
              <View layout={{ gap: 8, padding: 16 }}>
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Dot color={colors[entry.provider]} size={10} />
                  <Text fontSize={18} color={theme.foreground} layout={{ flex: 1 }}>
                    {PROVIDER_LABEL[entry.provider]}
                  </Text>
                  <UsageDeltaBadge delta={delta} locale={locale} compact />
                  <Text fontSize={18} color={theme.foreground}>
                    {currentFormatted}
                  </Text>
                </View>
                <ShareBar share={share} color={colors[entry.provider]} />
                <Text fontSize={14} color={theme.secondary}>
                  {m(msg`vs ${{ baseline: baseFormatted }} baseline`)}
                </Text>
                {tokensEfficiency !== null ? (
                  <ProviderWindowEfficiencyLines
                    provider={entry.provider}
                    quotaHistory={tokensEfficiency.current}
                    environmentLabels={tokensEfficiency.environmentLabels}
                  />
                ) : null}
              </View>
            </View>
          );
        })}
      </SectionCard>
    );
  }
  if (merged.providers.length === 0) return null;

  const ordered = [...merged.providers].sort((a, b) =>
    metric === "cost" ? b.costUsd - a.costUsd : b.totalTokens - a.totalTokens,
  );
  return (
    <SectionCard title={m(msg("Providers"))}>
      {ordered.map((provider, index) => {
        const share = metric === "cost" ? provider.costShare : provider.tokenShare;
        return (
          <View key={provider.provider}>
            {index > 0 ? <Hairline /> : null}
            <View layout={{ gap: 8, padding: 16 }}>
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Dot color={colors[provider.provider]} size={10} />
                <Text fontSize={18} color={theme.foreground} layout={{ flex: 1 }}>
                  {PROVIDER_LABEL[provider.provider]}
                </Text>
                <Text fontSize={18} color={theme.foreground}>
                  {metric === "cost"
                    ? formatUsd(provider.costUsd, locale)
                    : formatTokens(provider.totalTokens, locale)}
                </Text>
              </View>
              <ShareBar share={share} color={colors[provider.provider]} />
              <Text fontSize={14} color={theme.secondary}>
                {metric === "cost"
                  ? m(
                      msg`${{ share: formatPercent(share, undefined, locale) }} of cost · ${{ tokens: formatTokens(provider.totalTokens, locale) }} tokens`,
                    )
                  : m(
                      msg`${{ share: formatPercent(share, undefined, locale) }} of tokens · ${{ cost: formatUsd(provider.costUsd, locale) }}`,
                    )}
              </Text>
              {tokensEfficiency !== null ? (
                <ProviderWindowEfficiencyLines
                  provider={provider.provider}
                  quotaHistory={tokensEfficiency.current}
                  environmentLabels={tokensEfficiency.environmentLabels}
                />
              ) : null}
            </View>
          </View>
        );
      })}
    </SectionCard>
  );
}

function MetricCell(props: {
  readonly label: string;
  readonly value: string;
  readonly baselineValue?: string | undefined;
  readonly detail: string;
  readonly delta?: Parameters<typeof UsageDeltaBadge>[0]["delta"] | undefined;
  readonly locale?: string | undefined;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flex: 1, gap: 4, padding: 16 }}>
      <Text fontSize={14} color={theme.secondary}>
        {props.label}
      </Text>
      <Text fontSize={20} fontWeight="medium" color={theme.foreground}>
        {props.value}
      </Text>
      {props.delta && props.locale ? (
        <UsageDeltaBadge delta={props.delta} locale={props.locale} compact />
      ) : null}
      {props.baselineValue ? (
        <Text fontSize={12} color={theme.secondary}>
          {props.baselineValue}
        </Text>
      ) : null}
      <Text fontSize={12} color={theme.tertiary} numberOfLines={0}>
        {props.detail}
      </Text>
    </View>
  );
}

function TotalsSection(props: {
  readonly merged: MergedUsage;
  readonly baselineMerged?: MergedUsage | null | undefined;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly isPast24Hours: boolean;
}) {
  const { merged, baselineMerged, comparison } = props;
  const m = useMessages();
  const locale = useFormattingLocale();
  const cells = buildCompareTotalsCells({
    merged,
    baselineMerged,
    comparison,
    isPast24Hours: props.isPast24Hours,
    locale,
    unavailableLabel: m(msg({ context: "unavailable baseline delta badge" })`Unavailable`),
    unpricedLabel: m(msg({ context: "unpriced model delta badge" })`Unpriced`),
    labels: {
      processedTokens: m(msg("Processed tokens")),
      cacheSavings: m(msg("Cache savings")),
      cacheHit: m(msg`Cache hit`),
      cachedInput: m(msg("Cached input")),
      uncachedInput: m(msg("Uncached input")),
      output: m(msg({ context: "output tokens" })`Output`),
      unpriced: m(msg({ context: "share of usage records with no known price" })`Unpriced`),
      perActiveHour: (tokens) => m(msg`${{ tokens }} per active hour`),
      perActiveDay: (tokens) => m(msg`${{ tokens }} per active day`),
      ratioRawCost: (ratio) => m(msg`${{ ratio }}x the raw cost`),
      vsFullRates: m(
        msg({
          context: "detail under the cache savings amount, compared with full input prices",
        })`vs full input rates`,
      ),
      ofObservedInput: (share) => m(msg`${{ share }} of observed input`),
      cacheWrites: (tokens) => m(msg`${{ tokens }} cache writes`),
      inclReasoning: (tokens) => m(msg`incl. ${{ tokens }} reasoning`),
      excludedFromCost: m(
        msg({
          context: "detail under a percentage of usage records that have no known price",
        })`of records, excluded from cost`,
      ),
      ofTotalInput: m(msg`of total input`),
      vsBaseline: (value) => m(msg`vs ${{ value }}`),
    },
  });
  const pairs: (typeof cells)[number][][] = [];
  for (let i = 0; i < cells.length; i += 2) {
    pairs.push(cells.slice(i, i + 2));
  }
  return (
    <SectionCard title={m(msg("Totals"))}>
      {pairs.map((pair) => (
        <View key={pair[0]!.id} layout={{ flexDirection: "row" }}>
          {pair.map((cell) => (
            <MetricCell
              key={cell.id}
              label={cell.label}
              value={cell.value}
              baselineValue={cell.baselineValue}
              detail={cell.detail}
              delta={cell.delta}
              locale={locale}
            />
          ))}
          {pair.length === 1 ? <View layout={{ flex: 1 }} /> : null}
        </View>
      ))}
    </SectionCard>
  );
}

function CostShareBar(props: {
  readonly label: string;
  readonly segments: readonly { label: string; value: number; color: string }[];
  readonly aside?: string;
  readonly locale: string;
}) {
  const theme = useTheme();
  const visible = props.segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return null;
  return (
    <View layout={{ gap: 12, padding: 16 }}>
      <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <Text fontSize={14} color={theme.secondary}>
          {props.label}
        </Text>
        {props.aside === undefined ? null : (
          <Text fontSize={14} color={theme.secondary}>
            {props.aside}
          </Text>
        )}
      </View>
      <View layout={{ height: 8, flexDirection: "row", gap: 2 }}>
        {visible.map((segment) => (
          <View
            key={segment.label}
            // Grow by percent share: flex-grow values summing under 1 leave part of the track empty.
            layout={{ flex: (segment.value / total) * 100 }}
            style={{ background: segment.color, cornerRadius: 2 }}
          />
        ))}
      </View>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 6 }}>
        {visible.map((segment) => (
          <View key={segment.label} layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Dot color={segment.color} size={8} square />
            <Text fontSize={14} color={theme.secondary}>
              {segment.label}
            </Text>
            <Text fontSize={14} color={theme.foreground}>
              {formatUsd(segment.value, props.locale)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function CostSection(props: { readonly merged: MergedUsage }) {
  const { categoryCost, speedCost } = props.merged;
  const colors = useUsageMixColors();
  const m = useMessages();
  const locale = useFormattingLocale();
  return (
    <SectionCard title={m(msg({ context: "section heading" })`Cost`)}>
      <CostShareBar
        label={m(msg("By type"))}
        locale={locale}
        segments={[
          {
            label: m(msg({ context: "input tokens" })`Input`),
            value: categoryCost.input,
            color: colors.input,
          },
          { label: m(msg("Cache read")), value: categoryCost.cacheRead, color: colors.cacheRead },
          {
            label: m(msg("Cache write")),
            value: categoryCost.cacheWrite,
            color: colors.cacheWrite,
          },
          {
            label: m(msg({ context: "output tokens" })`Output`),
            value: categoryCost.output,
            color: colors.output,
          },
          // Reported cost with no rates to split it, or from older servers. Below a cent it is rounding.
          {
            label: m(msg({ context: "cost category" })`Other`),
            value: categoryCost.unsplit >= 0.005 ? categoryCost.unsplit : 0,
            color: colors.other,
          },
        ]}
      />
      {speedCost.fast + speedCost.ultrafast > 0 ? (
        <View>
          <Hairline />
          <CostShareBar
            label={m(msg("By speed"))}
            locale={locale}
            aside={m(msg`${{ cost: formatUsd(speedCost.premium, locale) }} premium`)}
            segments={[
              {
                label: m(msg({ context: "model speed tier" })`Standard`),
                value: speedCost.standard,
                color: colors.standard,
              },
              {
                label: m(msg({ context: "model speed tier" })`Fast`),
                value: speedCost.fast,
                color: colors.fast,
              },
              {
                label: m(msg({ context: "model speed tier" })`Ultrafast`),
                value: speedCost.ultrafast,
                color: colors.ultrafast,
              },
            ]}
          />
        </View>
      ) : null}
    </SectionCard>
  );
}

function ModelsSection(props: {
  readonly merged: MergedUsage;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly metric: UsageChartMetric;
  readonly tokensEfficiency: TokensViewEfficiency | null;
}) {
  const { merged, comparison, metric, tokensEfficiency } = props;
  const theme = useTheme();
  const m = useMessages();
  const colors = useProviderColors();
  const locale = useFormattingLocale();
  if (comparison && comparison.models.length > 0 && comparison.costUsd.state !== "unavailable") {
    const ordered = [...comparison.models].sort((a, b) =>
      metric === "cost"
        ? (b.current?.costUsd ?? 0) - (a.current?.costUsd ?? 0) ||
          (b.current?.totalTokens ?? 0) - (a.current?.totalTokens ?? 0)
        : (b.current?.totalTokens ?? 0) - (a.current?.totalTokens ?? 0) ||
          (b.current?.costUsd ?? 0) - (a.current?.costUsd ?? 0),
    );
    return (
      <SectionCard title={m(msg("By model"))}>
        {ordered.map((entry, index) => {
          const delta = metric === "cost" ? entry.cost : entry.tokens;
          const currentUnknown = entry.current !== null && isModelCostUnknown(entry.current);
          const baselineUnknown = entry.baseline !== null && isModelCostUnknown(entry.baseline);
          const baseText =
            metric === "tokens"
              ? formatTokens(entry.baseline?.totalTokens ?? 0, locale)
              : baselineUnknown
                ? m(msg({ context: "model with no known price" })`Unpriced`)
                : formatUsd(entry.baseline?.costUsd ?? 0, locale);
          return (
            <View key={entry.key}>
              {index > 0 ? <Hairline /> : null}
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 16 }}>
                <Dot color={colors[entry.provider]} size={10} />
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text fontSize={16} color={theme.foreground} numberOfLines={1}>
                    {entry.model}
                  </Text>
                  <Text fontSize={14} color={theme.secondary} numberOfLines={1}>
                    {m(msg`vs ${{ baseline: baseText }} baseline`)}
                  </Text>
                  {tokensEfficiency !== null ? (
                    <ModelTokenEfficiencyLine
                      provider={entry.provider}
                      model={entry.model}
                      current={tokensEfficiency.current}
                      baseline={tokensEfficiency.baseline}
                    />
                  ) : null}
                </View>
                <View layout={{ alignItems: "flex-end", gap: 4 }}>
                  <Text fontSize={16} color={theme.foreground}>
                    {metric === "tokens"
                      ? formatTokens(entry.current?.totalTokens ?? 0, locale)
                      : currentUnknown
                        ? m(msg({ context: "model with no known price" })`Unpriced`)
                        : formatUsd(entry.current?.costUsd ?? 0, locale)}
                  </Text>
                  <UsageDeltaBadge delta={delta} locale={locale} compact />
                </View>
              </View>
            </View>
          );
        })}
      </SectionCard>
    );
  }
  if (merged.models.length === 0) return null;

  const ordered = [...merged.models].sort((a, b) =>
    metric === "cost"
      ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
      : b.totalTokens - a.totalTokens || b.costUsd - a.costUsd,
  );
  return (
    <SectionCard title={m(msg("By model"))}>
      {ordered.map((model, index) => {
        const unknown = isModelCostUnknown(model);
        const detail =
          metric === "tokens"
            ? unknown
              ? m(
                  msg`${{ share: formatPercent(model.tokenShare, undefined, locale) }} of tokens · no known rates`,
                )
              : m(
                  msg`${{ share: formatPercent(model.tokenShare, undefined, locale) }} of tokens · ${{ cost: formatUsd(model.costUsd, locale) }}`,
                )
            : unknown
              ? m(
                  msg`no known rates · ${{ tokens: formatTokens(model.totalTokens, locale) }} tokens`,
                )
              : m(
                  msg`${{ share: formatPercent(model.costShare, undefined, locale) }} of cost · ${{ tokens: formatTokens(model.totalTokens, locale) }} tokens`,
                );
        return (
          <View key={`${model.provider}:${model.model}`}>
            {index > 0 ? <Hairline /> : null}
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 16 }}>
              <Dot color={colors[model.provider]} size={10} />
              <View layout={{ flex: 1, gap: 2 }}>
                <Text fontSize={16} color={theme.foreground} numberOfLines={1} iosRenderer="label">
                  {model.model}
                </Text>
                <Text fontSize={14} color={theme.secondary} numberOfLines={1} iosRenderer="label">
                  {detail}
                </Text>
                {tokensEfficiency !== null ? (
                  <ModelTokenEfficiencyLine
                    provider={model.provider}
                    model={model.model}
                    current={tokensEfficiency.current}
                  />
                ) : null}
              </View>
              <Text fontSize={16} color={theme.foreground}>
                {metric === "tokens"
                  ? formatTokens(model.totalTokens, locale)
                  : unknown
                    ? m(msg({ context: "model with no known price" })`Unpriced`)
                    : formatUsd(model.costUsd, locale)}
              </Text>
            </View>
          </View>
        );
      })}
    </SectionCard>
  );
}
