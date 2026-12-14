import { toggleUsageProvider } from "@t3tools/client-runtime/state/usage";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { ChatGptUsageSummary } from "./ChatGptUsageSummary";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import {
  EnvironmentId,
  USAGE_CONTRACT_VERSION,
  type UsageProviderKind,
  type UsageQuotaEfficiencyScale,
} from "@t3tools/contracts";
import { type RouteProp, useIsFocused, useRoute } from "@react-navigation/native";
import {
  updatingProvidersLabel,
  usageEnvironmentProgress,
  usageProgress,
} from "@t3tools/client-runtime/state/usage-progress";
import { computeMetricDelta, type UsageComparisonSummary } from "@t3tools/shared/usageCompare";
import {
  isCompatibleUsageContractVersion,
  isModelCostUnknown,
  type DailyTotals,
  type MergedUsage,
} from "@t3tools/shared/usageMerge";
import {
  enumerateDays,
  enumerateHourStarts,
  formatCount,
  formatPercent,
  formatTokens,
  formatUsd,
  makeWindow,
} from "@t3tools/shared/usageFormat";
import { formatUsageContractMismatch, usageSourceMessages } from "@t3tools/shared/usageFormatCopy";
import {
  msg,
  T,
  useGT,
  useLocale,
  useMessages,
  Var,
  plural,
  part,
  type Msg,
} from "gt-react-native";
import { use, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { RefreshControl } from "../../components/ui/RefreshControl";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useReduceMotionEnabled } from "../../lib/appState";
import { AppText as Text } from "../../components/ui/AppText";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { cn } from "../../lib/cn";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useUsage, type EnvironmentUsageStatus } from "../../state/usage";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { usageAxisDayLabel, usageAxisHourLabel } from "./usageAxisLabels";
import { UsageAccessCard, type UsageAccessPrompt } from "./UsageAccessCard";
import { compareHeroSubtitle, UsageCompareControls } from "./UsageCompareControls";
import { useQuotaEfficiencyDisplayOptions } from "./UsageQuotaEfficiencyBlock";
import {
  buildCompareTotalsCells,
  resolveUsageSummaryTimeBounds,
  type MobileComparePreset,
} from "./usageCompareState";
import { UsageDailyChart } from "./UsageDailyChart";
import { UsageDeltaBadge } from "./UsageDeltaBadge";
import { toggleUsageEnvironment } from "./usageEnvironmentSelection";
import { useRefreshLimits } from "./UsageLimitsSection";
import { UsageLimitsSection } from "./UsageLimitsPooled";
import type { UsageChartMetric } from "./usageChartData";
import {
  PROVIDER_ORDER,
  PROVIDER_LABEL,
  useProviderColors,
  useUsageMixColors,
} from "./usageProviders";
import {
  ModelTokenEfficiencyLine,
  ProviderWindowEfficiencyLines,
  useTokensViewQuotaHistory,
  type TokensViewQuotaHistory,
} from "./UsageTokensQuotaEfficiency";
import { useMobileCompareControls, useUsageComparison } from "./useUsageComparison";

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
  {
    value: 1,
    label: msg({ context: "short label for the past 24 hours" })`24h`,
    accessibilityLabel: msg("Past 24 hours"),
  },
  {
    value: 7,
    label: msg({ context: "short label for the past 7 days" })`7d`,
    accessibilityLabel: msg("Past 7 days"),
  },
  {
    value: 30,
    label: msg({ context: "short label for the past 30 days" })`30d`,
    accessibilityLabel: msg("Past 30 days"),
  },
  {
    value: 90,
    label: msg({ context: "short label for the past 90 days" })`90d`,
    accessibilityLabel: msg("Past 90 days"),
  },
] as const;

const EFFICIENCY_SCALE_OPTIONS = [
  {
    value: "per_1_percent",
    label: msg({ context: "quota efficiency scale, per one percent" })`/ 1%`,
    accessibilityLabel: msg("Quota estimate scale, per 1 percent"),
  },
  {
    value: "per_100_percent",
    label: msg({ context: "quota efficiency scale, per hundred percent" })`/ 100%`,
    accessibilityLabel: msg("Quota estimate scale, per 100 percent"),
  },
] as const satisfies readonly {
  readonly value: UsageQuotaEfficiencyScale;
  readonly label: string | Msg;
  readonly accessibilityLabel: string | Msg;
}[];

const CHART_HEIGHT = 180;
const WIDE_CHART_HEIGHT = 260;
// Below this the page keeps the phone's single column.
const WIDE_WIDTH = 600;
const MAX_CONTENT_WIDTH = 1080;
const providerLabel = (provider: UsageProviderKind) => PROVIDER_LABEL[provider];

export function UsageRouteScreen(props: {
  readonly workspace?: boolean;
  readonly headerTrailing?: ReactNode;
}) {
  const route = useRoute<RouteProp<{ Usage: { tab?: string } | undefined }, "Usage">>();
  return (
    <UsageScreen
      workspace={props.workspace}
      headerTrailing={props.headerTrailing}
      tabParam={route.params?.tab}
    />
  );
}

function UsageScreen(props: {
  readonly workspace?: boolean;
  readonly headerTrailing?: ReactNode;
  readonly tabParam: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const formattingLocale = useFormattingLocale();
  const viewOptions = VIEW_OPTIONS.map((option) => ({ ...option, label: m(option.label) }));
  const windowOptions = WINDOW_OPTIONS.map((option) => ({
    ...option,
    label: m(option.label),
    accessibilityLabel: m(option.accessibilityLabel),
  }));
  const insets = useSafeAreaInsets();
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  const [selection, setSelection] = useState(() => ({
    params: props.tabParam,
    view: (props.tabParam === "usage" ? "cost" : "limits") as UsageView,
  }));
  if (selection.params !== props.tabParam) {
    setSelection({
      params: props.tabParam,
      view: props.tabParam === "usage" ? "cost" : "limits",
    });
  }
  const { view } = selection;
  const setView = (view: UsageView) => setSelection({ params: props.tabParam, view });
  const [measuredWidth, setWidth] = useState(0);
  // A workspace pane knows its width in the render that resizes it; measuring lags a frame.
  const width = useWorkspaceSettledContentWidth() ?? measuredWidth;
  const wide = width >= WIDE_WIDTH;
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
  const compareControls = useMobileCompareControls();
  const quotaEfficiencyDisplayOptions = useQuotaEfficiencyDisplayOptions();
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const selectQuotaEfficiencyScale = (scale: UsageQuotaEfficiencyScale) => {
    void savePreferences({ usageQuotaEfficiencyScale: scale });
  };
  const isComparing = compareControls.state.preset !== "off";
  const singleUsage = useUsage(
    window,
    selectedEnvironmentIds,
    hiddenProviders,
    !headerOnly && !isComparing,
  );
  const comparison = useUsageComparison({
    state: compareControls.state,
    nowMs: compareControls.nowMs,
    timeZone: compareControls.timeZone,
    selectedEnvironmentIds,
    hiddenProviders,
    load: !headerOnly,
  });
  const environments = isComparing ? comparison.environmentsA : singleUsage.environments;
  const selectedEnvironments = isComparing
    ? comparison.environmentsA
    : singleUsage.selectedEnvironments;
  const isPending = isComparing ? comparison.isPending : singleUsage.isPending;
  const shownWindows = comparison.shown?.windows ?? comparison.windows;
  const activeMerged = isComparing
    ? (comparison.shown?.currentMerged ?? comparison.currentOnlyMerged ?? singleUsage.merged)
    : singleUsage.merged;
  const baselineMerged = isComparing ? (comparison.shown?.baselineMerged ?? null) : null;
  const activeComparison = isComparing ? (comparison.shown?.comparison ?? null) : null;
  const comparableBaselineMerged =
    isComparing && (comparison.shown?.hasComparableEnvironments ?? false) ? baselineMerged : null;

  const isFocused = useIsFocused();
  const limits = useRefreshLimits(
    selectedEnvironmentIds,
    isFocused && view === "limits" && !headerOnly,
  );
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
  const accessPrompts: UsageAccessPrompt[] = selectedEnvironments.flatMap((environment) =>
    environment.accessRequests.map((request) => ({
      ...request,
      environmentId: environment.environmentId,
      environmentLabel: environment.label,
    })),
  );

  const activeWindowInput = isComparing && shownWindows ? shownWindows.current.input : window;
  const activeIsHourly = activeWindowInput.resolution === "hour";
  const days = enumerateDays(activeWindowInput.sinceDay, activeWindowInput.untilDay);
  const chartDays =
    activeIsHourly &&
    activeWindowInput.sinceTime !== undefined &&
    activeWindowInput.untilTime !== undefined
      ? enumerateHourStarts(activeWindowInput.sinceTime, activeWindowInput.untilTime)
      : days;
  const toChartTotals = (source: MergedUsage, hourly: boolean): readonly DailyTotals[] =>
    hourly
      ? source.hourly.map((hour) => ({
          day: hour.hourStart,
          costUsd: hour.costUsd,
          totalTokens: hour.totalTokens,
          byProvider: hour.byProvider,
        }))
      : source.daily;
  const chartTotals: readonly DailyTotals[] = toChartTotals(activeMerged, activeIsHourly);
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

  const tokensQuotaActive = view === "tokens" && isFocused && !headerOnly;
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

  const [refreshingUsage, setRefreshingUsage] = useState(false);
  const refreshingRef = useRef(false);
  const showingLimits = view === "limits";
  const metric: UsageChartMetric = view === "tokens" ? "tokens" : "cost";
  const progress = usageProgress(
    isComparing ? [...comparison.environmentsA, ...comparison.environmentsB] : selectedEnvironments,
    {
      refreshing: refreshingUsage,
      providerLabel,
    },
    m,
  );
  const selectWindow = (days: number) => {
    setWindowSelection({
      days,
      window: makeWindow(days, undefined, days === 1 ? "hour" : "day"),
    });
    if (isComparing) {
      const nextPreset: MobileComparePreset =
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
    void (isComparing ? comparison.refresh() : singleUsage.refresh(nextWindow)).finally(() => {
      refreshingRef.current = false;
      setRefreshingUsage(false);
    });
  };

  const chart = {
    merged: activeMerged,
    baselineMerged: comparableBaselineMerged,
    comparison: activeComparison,
    days: chartDays,
    daily: chartTotals,
    baselineDays: baselineChartDays,
    baselineDaily: baselineChartTotals,
    metric,
    sinceDay: activeWindowInput.sinceDay,
    untilDay: activeWindowInput.untilDay,
    isPast24Hours: activeIsHourly,
    timeZone: activeWindowInput.timeZone,
  };
  const providers = (
    <ProviderSection
      merged={activeMerged}
      comparison={activeComparison}
      metric={metric}
      compact={wide}
      tokensEfficiency={tokensEfficiency}
    />
  );

  const showEnvironmentFilter = environments.length > 0 || selectedEnvironmentIds !== null;
  const providerGroup = {
    id: "providers",
    title: gt`Providers`,
    items: [null, ...PROVIDER_ORDER].map((provider) => ({
      id: `provider:${provider ?? "all"}`,
      title: provider === null ? gt`All providers` : PROVIDER_LABEL[provider],
      selected: provider === null ? hiddenProviders.size === 0 : !hiddenProviders.has(provider),
      onPress: () => setHiddenProviders((hidden) => toggleUsageProvider(hidden, provider)),
    })),
  };
  const filterMenu = {
    title: showingLimits ? gt`Filter usage environments` : gt`Filters`,
    icon:
      selectedEnvironmentIds === null && (showingLimits || hiddenProviders.size === 0)
        ? ("line.3.horizontal.decrease" as const)
        : ("line.3.horizontal.decrease.circle.fill" as const),
    items: [
      {
        id: "all",
        title: gt`All environments`,
        selected: selectedEnvironmentIds === null,
        onPress: () => setSelectedEnvironmentIds(null),
      },
      ...environments.map((environment) => ({
        id: `environment:${environment.environmentId}`,
        title: environment.label,
        subtitle: usageEnvironmentStatus(environment, refreshingUsage, m),
        selected:
          selectedEnvironmentIds === null || selectedEnvironmentIds.has(environment.environmentId),
        onPress: () =>
          setSelectedEnvironmentIds((selected) =>
            toggleUsageEnvironment(selected, environments, environment.environmentId),
          ),
      })),
      ...(showingLimits ? [] : [providerGroup]),
    ],
  };

  return (
    <SettingsScreen
      title={gt({ context: "screen title" })`Usage`}
      menus={showEnvironmentFilter ? [filterMenu] : undefined}
      trailing={props.headerTrailing}
      workspaceRoot={props.workspace}
    >
      {headerOnly ? null : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          refreshControl={
            showingLimits || canReadDiagnostics ? (
              <RefreshControl
                refreshing={showingLimits ? limits.refreshing : refreshingUsage}
                onRefresh={showingLimits ? () => void limits.refresh() : refreshWindow}
              />
            ) : undefined
          }
        >
          <View className="w-full gap-6 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
            {wide ? (
              <View className="flex-row items-center gap-3">
                {showingLimits ? (
                  <View className="flex-1" />
                ) : (
                  <SegmentedControl
                    options={windowOptions}
                    selected={windowDays}
                    onSelect={selectWindow}
                    size="compact"
                    className="flex-1"
                  />
                )}
                <SegmentedControl
                  options={viewOptions}
                  selected={view}
                  onSelect={setView}
                  size="compact"
                  role="tab"
                  className="flex-1"
                />
              </View>
            ) : (
              <SegmentedControl
                options={viewOptions}
                selected={view}
                onSelect={setView}
                role="tab"
              />
            )}
            {view === "cost" ? null : (
              <QuotaEfficiencyScaleControl
                scale={quotaEfficiencyDisplayOptions.scale}
                onSelect={selectQuotaEfficiencyScale}
              />
            )}
            <Animated.View
              key={showingLimits ? "limits" : "usage"}
              entering={FadeIn.duration(160).reduceMotion(ReduceMotion.System)}
              className="gap-6"
            >
              {accessPrompts.length > 0 ? (
                <UsageAccessCard prompts={accessPrompts} />
              ) : showingLimits ? (
                <UsageLimitsSection
                  now={limits.now}
                  failedLabels={limits.failedLabels}
                  selectedEnvironmentIds={selectedEnvironmentIds}
                  wide={wide}
                />
              ) : (
                <>
                  {wide ? null : (
                    <SegmentedControl
                      options={windowOptions}
                      selected={windowDays}
                      onSelect={selectWindow}
                      size="compact"
                    />
                  )}
                  <UsageCompareControls
                    state={compareControls.state}
                    onChange={(next) => {
                      compareControls.setState(next);
                      if (next.preset === "7d") {
                        setWindowSelection({ days: 7, window: makeWindow(7) });
                      } else if (next.preset === "30d") {
                        setWindowSelection({ days: 30, window: makeWindow(30) });
                      } else if (next.preset === "90d") {
                        setWindowSelection({ days: 90, window: makeWindow(90) });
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
                  />
                  {hiddenProviders.has("codex") ? null : (
                    <ChatGptUsageSummary selectedEnvironmentIds={selectedEnvironmentIds} />
                  )}
                  {activeMerged.duplicateSources.length > 0 ? (
                    <Text className="text-sm text-foreground-muted">
                      <T>
                        Counted once across environments sharing a transcript directory:{" "}
                        <Var>{activeMerged.duplicateSources.join(", ")}</Var>
                      </T>
                    </Text>
                  ) : null}
                  {isPending ? (
                    <Text className="py-16 text-center text-base text-foreground-muted">
                      <T>Scanning provider transcripts…</T>
                    </Text>
                  ) : selectedEnvironments.length === 0 ? (
                    <Text className="py-16 text-center text-base text-foreground-muted">
                      {environments.length === 0
                        ? gt`Connect an environment to see usage.`
                        : gt`Select an environment to see usage.`}
                    </Text>
                  ) : !canReadDiagnostics ? (
                    <View className="gap-2 py-16">
                      {selectedEnvironments.map((environment) => (
                        <Text
                          key={environment.environmentId}
                          className="text-center text-base text-foreground-muted"
                        >
                          {selectedEnvironments.length > 1 ? `${environment.label}: ` : null}
                          {environment.error}
                        </Text>
                      ))}
                    </View>
                  ) : (
                    <>
                      {sourceMessages.map((message) => (
                        <Text key={message} className="text-sm text-foreground-muted">
                          {message}
                        </Text>
                      ))}
                      <UsageUpdating
                        dimmed={progress.dimmed || comparison.showingKept}
                        label={progress.label}
                      >
                        {wide ? (
                          <View className="flex-row gap-6">
                            <View className="w-72 gap-6">
                              <View className="rounded-[24px] border-continuous bg-grouped-card p-4">
                                <UsageSummary
                                  merged={activeMerged}
                                  baselineMerged={comparableBaselineMerged}
                                  comparison={activeComparison}
                                  metric={metric}
                                />
                              </View>
                              {providers}
                            </View>
                            <View className="min-w-0 flex-1">
                              <ChartCard
                                {...chart}
                                height={WIDE_CHART_HEIGHT}
                                fill
                                title={
                                  activeIsHourly
                                    ? metric === "cost"
                                      ? gt`Hourly cost`
                                      : gt`Hourly processed tokens`
                                    : metric === "cost"
                                      ? gt`Daily cost`
                                      : gt`Daily processed tokens`
                                }
                              />
                            </View>
                          </View>
                        ) : (
                          <>
                            <ChartCard {...chart} height={CHART_HEIGHT} />
                            {providers}
                          </>
                        )}
                        <TotalsSection
                          merged={activeMerged}
                          baselineMerged={comparableBaselineMerged}
                          comparison={activeComparison}
                          isPast24Hours={activeIsHourly}
                          columns={width >= 900 ? 6 : wide ? 3 : 2}
                        />
                        <CostSection merged={activeMerged} wide={wide} />
                        <ModelsSection
                          merged={activeMerged}
                          comparison={activeComparison}
                          metric={metric}
                          columns={wide ? 2 : 1}
                          tokensEfficiency={tokensEfficiency}
                        />
                      </UsageUpdating>
                    </>
                  )}
                </>
              )}
            </Animated.View>
          </View>
        </ScrollView>
      )}
    </SettingsScreen>
  );
}

function QuotaEfficiencyScaleControl(props: {
  readonly scale: UsageQuotaEfficiencyScale;
  readonly onSelect: (scale: UsageQuotaEfficiencyScale) => void;
}) {
  const m = useMessages();
  return (
    <SegmentedControl
      options={EFFICIENCY_SCALE_OPTIONS.map((option) => ({
        ...option,
        label: m(option.label),
        accessibilityLabel: m(option.accessibilityLabel),
      }))}
      selected={props.scale}
      onSelect={props.onSelect}
      size="compact"
      className="w-40 self-end"
    />
  );
}

function UsageUpdating({
  dimmed,
  label,
  children,
}: {
  readonly dimmed: boolean;
  readonly label: string | null;
  readonly children: ReactNode;
}) {
  const reduceMotion = useReduceMotionEnabled();
  // The delay keeps a quick refresh from flashing the content.
  const dimStyle = {
    opacity: dimmed ? 0.5 : 1,
    transitionProperty: "opacity",
    transitionDuration: reduceMotion ? 0 : 150,
    transitionDelay: dimmed ? 150 : 0,
  } as const;

  return (
    <View>
      <Animated.View style={dimStyle} className="gap-6" accessibilityState={{ busy: dimmed }}>
        {children}
      </Animated.View>
      {label !== null ? (
        <Animated.View
          entering={FadeIn.delay(150).duration(150).reduceMotion(ReduceMotion.System)}
          accessibilityLiveRegion="polite"
          pointerEvents="none"
          className="absolute right-4 top-4 h-5 max-w-[55%] flex-row items-center gap-1.5"
        >
          <AppActivityIndicator size="small" colorClassName="accent-adaptive-sky-600-400" />
          <Text className="shrink text-sm text-adaptive-sky-600-400" numberOfLines={1}>
            {label}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

function ChartCard(props: {
  readonly merged: MergedUsage;
  readonly baselineMerged?: MergedUsage | null;
  readonly comparison?: UsageComparisonSummary | null;
  readonly days: readonly string[];
  readonly daily: readonly DailyTotals[];
  readonly baselineDays?: readonly string[] | undefined;
  readonly baselineDaily?: readonly DailyTotals[] | undefined;
  readonly metric: UsageChartMetric;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly isPast24Hours: boolean;
  readonly timeZone: string;
  readonly height: number;
  /** Replaces the summary when it sits beside the chart. */
  readonly title?: string;
  /** Grows the chart past `height` to match a taller neighbouring column. */
  readonly fill?: boolean;
}) {
  const { merged, metric } = props;
  const gt = useGT();
  const colors = useProviderColors();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const isComparing = props.baselineDaily !== undefined && props.baselineDays !== undefined;
  const chartScopeKey = `${props.sinceDay}:${props.untilDay}:${props.baselineDays?.length ?? 0}:${metric}`;
  const [bucketPick, setBucketPick] = useState<{
    readonly key: string;
    readonly index: number | null;
  }>({ key: chartScopeKey, index: null });
  const selectedIndex = bucketPick.key === chartScopeKey ? bucketPick.index : null;
  const setSelectedIndex = (index: number | null) => setBucketPick({ key: chartScopeKey, index });

  const hasActivity =
    props.daily.some((period) => period.totalTokens > 0) ||
    (props.baselineDaily?.some((period) => period.totalTokens > 0) ?? false);
  const [fillHeight, setFillHeight] = useState(0);
  const height = props.fill ? Math.max(fillHeight, props.height) : props.height;

  const bucketTotalFor = (dayKey: string | undefined, list: readonly DailyTotals[] | undefined) => {
    if (!dayKey || !list) return null;
    const entry = list.find((item) => item.day === dayKey);
    if (!entry) return 0;
    return metric === "cost" ? entry.costUsd : entry.totalTokens;
  };
  const selectedDayA = selectedIndex !== null ? props.days[selectedIndex] : undefined;
  const selectedDayB =
    selectedIndex !== null && props.baselineDays ? props.baselineDays[selectedIndex] : undefined;
  const selectedValueA = bucketTotalFor(selectedDayA, props.daily);
  const selectedValueB = bucketTotalFor(selectedDayB, props.baselineDaily);
  const formatMetricValue = (value: number) =>
    metric === "cost" ? formatUsd(value, formattingLocale) : formatTokens(value, formattingLocale);
  const formatBucketLabel = (dayKey: string) =>
    props.isPast24Hours
      ? usageAxisHourLabel(dayKey, locale, props.timeZone)
      : usageAxisDayLabel(dayKey, locale);
  const selectedDelta =
    isComparing && selectedIndex !== null
      ? computeMetricDelta(
          selectedValueA,
          selectedValueB,
          metric === "cost" ? "currency" : "tokens",
          { unavailable: selectedValueB === null },
        )
      : null;

  const chart = hasActivity ? (
    <UsageDailyChart
      days={props.days}
      daily={props.daily}
      baselineDays={props.baselineDays}
      baselineDaily={props.baselineDaily}
      metric={metric}
      height={height}
      selectedIndex={selectedIndex}
      onSelectIndex={isComparing ? setSelectedIndex : undefined}
    />
  ) : (
    <View style={{ height }} className="items-center justify-center">
      <Text className="text-base text-foreground-muted">
        <T>No activity in this window.</T>
      </Text>
    </View>
  );

  return (
    <View
      className={`gap-4 rounded-[24px] border-continuous bg-grouped-card p-4${props.fill ? " flex-1" : ""}`}
    >
      {isComparing && selectedIndex !== null ? (
        <View className="gap-1.5">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text className="text-xs font-t3-medium text-foreground-muted">
              {`${selectedDayA ? formatBucketLabel(selectedDayA) : gt`None`} vs ${selectedDayB ? formatBucketLabel(selectedDayB) : gt`None`}`}
            </Text>
            {selectedDelta ? (
              <UsageDeltaBadge delta={selectedDelta} locale={formattingLocale} compact />
            ) : null}
          </View>
          <View className="flex-row items-baseline gap-3">
            <Text className="text-2xl font-t3-bold tabular-nums text-foreground">
              {selectedValueA !== null ? formatMetricValue(selectedValueA) : gt`None`}
            </Text>
            <Text className="text-sm tabular-nums text-foreground-muted">
              {selectedValueB !== null
                ? gt`vs ${{ baseline: formatMetricValue(selectedValueB) }}`
                : gt`No matching baseline`}
            </Text>
          </View>
        </View>
      ) : props.title ? (
        <Text className="text-sm font-t3-medium text-foreground">{props.title}</Text>
      ) : (
        <UsageSummary
          merged={merged}
          baselineMerged={props.baselineMerged}
          comparison={props.comparison}
          metric={metric}
        />
      )}

      {props.fill ? (
        // Absolute so the measured slot can shrink again when the neighbour gets shorter.
        <View
          className="flex-1"
          style={{ minHeight: props.height }}
          onLayout={(event) => setFillHeight(event.nativeEvent.layout.height)}
        >
          <View className="absolute inset-0">{chart}</View>
        </View>
      ) : (
        chart
      )}

      <View className="gap-2">
        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground-tertiary">
            {props.isPast24Hours
              ? usageAxisHourLabel(props.days[0] ?? "", locale, props.timeZone)
              : usageAxisDayLabel(props.sinceDay, locale)}
          </Text>
          <Text className="text-xs text-foreground-tertiary">
            {props.isPast24Hours
              ? usageAxisHourLabel(props.days[props.days.length - 1] ?? "", locale, props.timeZone)
              : usageAxisDayLabel(props.untilDay, locale)}
          </Text>
        </View>
        <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
          {merged.providers.map((provider) => (
            <View key={provider.provider} className="flex-row items-center gap-1.5">
              <View
                className="size-2 rounded-full"
                style={{ backgroundColor: colors[provider.provider] }}
              />
              <Text className="text-xs text-foreground-muted">
                {PROVIDER_LABEL[provider.provider]}
              </Text>
            </View>
          ))}
          {isComparing ? (
            <View className="flex-row items-center gap-1.5">
              <View className="size-2 rounded-xs border border-foreground-muted/50 bg-foreground-muted/30" />
              <Text className="text-xs text-foreground-muted">
                <T>Baseline</T>
              </Text>
            </View>
          ) : null}
        </View>
      </View>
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
  const gt = useGT();
  const locale = useFormattingLocale();
  const heroDelta = comparison
    ? metric === "cost"
      ? comparison.costUsd
      : comparison.totalTokens
    : null;
  const baselineSubtitle = compareHeroSubtitle(
    comparison ?? null,
    baselineMerged ?? null,
    metric,
    locale,
    gt,
  );
  return (
    <View className="gap-1">
      <Text className="text-sm text-foreground-muted">
        {metric === "cost" ? gt`Raw token cost` : gt`Processed tokens`}
      </Text>
      <Text className="text-4xl font-t3-bold tabular-nums text-foreground">
        {metric === "cost"
          ? heroDelta?.state === "unpriced" && heroDelta.current === null
            ? gt({ context: "unpriced model delta badge" })`Unpriced`
            : `${formatUsd(merged.costUsd, locale)}*`
          : formatTokens(merged.totalTokens, locale)}
      </Text>
      {heroDelta ? (
        <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
          <UsageDeltaBadge delta={heroDelta} locale={locale} showAbsolute />
          {baselineSubtitle ? (
            <Text className="text-xs tabular-nums text-foreground-muted">{baselineSubtitle}</Text>
          ) : null}
        </View>
      ) : null}
      <Text className="text-sm text-foreground-muted">
        {metric === "cost"
          ? gt`* if billed at full API rate`
          : gt`${plural(
              { count: merged.sessions },
              {
                one: part`Across ${{ sessions: formatCount(merged.sessions, locale) }} session`,
                other: part`Across ${{ sessions: formatCount(merged.sessions, locale) }} sessions`,
              },
            )}`}
      </Text>
    </View>
  );
}

function ProviderSection(props: {
  readonly merged: MergedUsage;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly metric: UsageChartMetric;
  /** Drops the share bar so the list fits beside the chart. */
  readonly compact: boolean;
  readonly tokensEfficiency: TokensViewEfficiency | null;
}) {
  const { merged, comparison, metric, tokensEfficiency } = props;
  const colors = useProviderColors();
  const gt = useGT();
  const locale = useFormattingLocale();
  if (comparison && comparison.providers.length > 0 && comparison.costUsd.state !== "unavailable") {
    // Hermes lacks toSorted.
    const field = metric === "cost" ? "costUsd" : "totalTokens";
    const ordered = [...comparison.providers].sort((a, b) => {
      const current = (b.current?.[field] ?? 0) - (a.current?.[field] ?? 0);
      return current || (b.baseline?.[field] ?? 0) - (a.baseline?.[field] ?? 0);
    });
    const unpricedLabel = gt({ context: "unpriced model delta badge" })`Unpriced`;
    const unavailableLabel = gt({ context: "unavailable baseline delta badge" })`Unavailable`;
    return (
      <SettingsSection title={gt`Providers`}>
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
            <View
              key={entry.provider}
              className={cn(
                props.compact ? "gap-1 px-4 py-3" : "gap-2 p-4",
                index > 0 && "border-t border-border-subtle",
              )}
            >
              <View className="flex-row items-center justify-between gap-2">
                <View className="min-w-0 flex-1 flex-row items-center gap-2">
                  <View
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: colors[entry.provider] }}
                  />
                  <Text
                    className={
                      props.compact ? "text-base text-foreground" : "text-lg text-foreground"
                    }
                    numberOfLines={1}
                  >
                    {PROVIDER_LABEL[entry.provider]}
                  </Text>
                </View>
                <View className="flex-row items-center gap-2">
                  <UsageDeltaBadge delta={delta} locale={locale} compact />
                  <Text
                    className={
                      props.compact
                        ? "text-base tabular-nums text-foreground"
                        : "text-lg tabular-nums text-foreground"
                    }
                  >
                    {currentFormatted}
                  </Text>
                </View>
              </View>
              {props.compact ? null : (
                <View className="h-1 flex-row overflow-hidden rounded-full bg-subtle">
                  <View
                    className="h-full rounded-full"
                    style={{ flex: share, backgroundColor: colors[entry.provider] }}
                  />
                  <View style={{ flex: 1 - share }} />
                </View>
              )}
              <Text className="text-sm tabular-nums text-foreground-muted">
                {gt`vs ${{ baseline: baseFormatted }} baseline`}
              </Text>
              {tokensEfficiency !== null ? (
                <ProviderWindowEfficiencyLines
                  provider={entry.provider}
                  quotaHistory={tokensEfficiency.current}
                  environmentLabels={tokensEfficiency.environmentLabels}
                />
              ) : null}
            </View>
          );
        })}
      </SettingsSection>
    );
  }
  if (merged.providers.length === 0) return null;

  // Hermes lacks toSorted.
  const ordered = [...merged.providers].sort((a, b) =>
    metric === "cost" ? b.costUsd - a.costUsd : b.totalTokens - a.totalTokens,
  );

  return (
    <SettingsSection title={gt`Providers`}>
      {ordered.map((provider, index) => {
        const share = metric === "cost" ? provider.costShare : provider.tokenShare;
        return (
          <View
            key={provider.provider}
            className={cn(
              props.compact ? "gap-0.5 px-4 py-3" : "gap-2 p-4",
              index > 0 && "border-t border-border-subtle",
            )}
          >
            <View className="flex-row items-baseline justify-between gap-3">
              <View className="flex-row items-center gap-2">
                <View
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: colors[provider.provider] }}
                />
                <Text
                  className={
                    props.compact ? "text-base text-foreground" : "text-lg text-foreground"
                  }
                >
                  {PROVIDER_LABEL[provider.provider]}
                </Text>
              </View>
              <Text
                className={
                  props.compact
                    ? "text-base tabular-nums text-foreground"
                    : "text-lg tabular-nums text-foreground"
                }
              >
                {metric === "cost"
                  ? formatUsd(provider.costUsd, locale)
                  : formatTokens(provider.totalTokens, locale)}
              </Text>
            </View>
            {props.compact ? null : (
              <View className="h-1 flex-row overflow-hidden rounded-full bg-subtle">
                <View
                  className="h-full rounded-full"
                  style={{ flex: share, backgroundColor: colors[provider.provider] }}
                />
                <View style={{ flex: 1 - share }} />
              </View>
            )}
            <Text className="text-sm text-foreground-muted">
              {metric === "cost"
                ? gt`${{ share: formatPercent(share, undefined, locale) }} of cost · ${{ tokens: formatTokens(provider.totalTokens, locale) }} ${plural(
                    { n: Math.round(provider.totalTokens) },
                    {
                      one: "token",
                      other: "tokens",
                    },
                  )}`
                : gt`${{ share: formatPercent(share, undefined, locale) }} of tokens · ${{ cost: formatUsd(provider.costUsd, locale) }}`}
            </Text>
            {tokensEfficiency !== null ? (
              <ProviderWindowEfficiencyLines
                provider={provider.provider}
                quotaHistory={tokensEfficiency.current}
                environmentLabels={tokensEfficiency.environmentLabels}
              />
            ) : null}
          </View>
        );
      })}
    </SettingsSection>
  );
}

function TotalsSection(props: {
  readonly merged: MergedUsage;
  readonly baselineMerged?: MergedUsage | null | undefined;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly isPast24Hours: boolean;
  readonly columns: number;
}) {
  const { merged, baselineMerged, comparison } = props;
  const gt = useGT();
  const locale = useFormattingLocale();
  const cells = buildCompareTotalsCells({
    merged,
    baselineMerged,
    comparison,
    isPast24Hours: props.isPast24Hours,
    locale,
    unavailableLabel: gt({ context: "unavailable baseline delta badge" })`Unavailable`,
    unpricedLabel: gt({ context: "unpriced model delta badge" })`Unpriced`,
    labels: {
      processedTokens: gt`Processed tokens`,
      cacheSavings: gt`Cache savings`,
      cacheHit: gt`Cache hit`,
      cachedInput: gt`Cached input`,
      uncachedInput: gt`Uncached input`,
      output: gt({ context: "output tokens" })`Output`,
      unpriced: gt({ context: "share of usage records with no known price" })`Unpriced`,
      perActiveHour: (tokens) => gt`${{ tokens }} per active hour`,
      perActiveDay: (tokens) => gt`${{ tokens }} per active day`,
      ratioRawCost: (ratio) => gt`${{ ratio }}x the raw cost`,
      vsFullRates: gt({
        context: "detail under the cache savings amount, compared with full input prices",
      })`vs full input rates`,
      ofObservedInput: (share) => gt`${{ share }} of observed input`,
      cacheWrites: (tokens) =>
        gt`${plural(
          { n: merged.cacheCreationTokens },
          {
            one: part`${{ tokens }} token written to cache`,
            other: part`${{ tokens }} tokens written to cache`,
          },
        )}`,
      inclReasoning: (tokens) => gt`incl. ${{ tokens }} reasoning`,
      excludedFromCost: gt({
        context: "detail under a percentage of usage records that have no known price",
      })`of records, excluded from cost`,
      ofTotalInput: gt`of total input`,
      vsBaseline: (value) => gt`vs ${{ value }}`,
    },
  });

  return (
    <SettingsSection title={gt`Totals`}>
      <View className="flex-row flex-wrap">
        {cells.map((cell) => (
          <MetricCell
            key={cell.id}
            columns={props.columns}
            label={cell.label}
            value={cell.value}
            baselineValue={cell.baselineValue}
            detail={cell.detail}
            delta={cell.delta}
            locale={locale}
          />
        ))}
      </View>
    </SettingsSection>
  );
}

function CostSection(props: { readonly merged: MergedUsage; readonly wide: boolean }) {
  const { categoryCost, speedCost } = props.merged;
  const colors = useUsageMixColors();
  const gt = useGT();
  const locale = useFormattingLocale();
  const byType = [
    {
      label: gt({ context: "input tokens" })`Input`,
      value: categoryCost.input,
      color: colors.input,
    },
    { label: gt`Cache read`, value: categoryCost.cacheRead, color: colors.cacheRead },
    { label: gt`Cache write`, value: categoryCost.cacheWrite, color: colors.cacheWrite },
    {
      label: gt({ context: "output tokens" })`Output`,
      value: categoryCost.output,
      color: colors.output,
    },
    // Reported cost with no rates to split it, or from older servers. Below a
    // cent it is rounding, not usage.
    {
      label: gt({ context: "cost category" })`Other`,
      value: categoryCost.unsplit >= 0.005 ? categoryCost.unsplit : 0,
      color: colors.other,
    },
  ];
  const bySpeed = [
    {
      label: gt({ context: "model speed tier" })`Standard`,
      value: speedCost.standard,
      color: colors.standard,
    },
    {
      label: gt({ context: "model speed tier" })`Fast`,
      value: speedCost.fast,
      color: colors.fast,
    },
    {
      label: gt({ context: "model speed tier" })`Ultrafast`,
      value: speedCost.ultrafast,
      color: colors.ultrafast,
    },
  ];
  if (props.merged.costUsd <= 0) return null;

  return (
    <SettingsSection title={gt({ context: "section heading" })`Cost`}>
      <View className={props.wide ? "flex-row" : undefined}>
        <View className={props.wide ? "min-w-0 flex-1" : undefined}>
          <ShareBar label={gt`By type`} segments={byType} />
        </View>
        {speedCost.fast + speedCost.ultrafast > 0 ? (
          <View
            className={
              props.wide
                ? "min-w-0 flex-1 border-l border-border-subtle"
                : "border-t border-border-subtle"
            }
          >
            <ShareBar
              label={gt`By speed`}
              segments={bySpeed}
              aside={gt`${{ cost: formatUsd(speedCost.premium, locale) }} premium`}
            />
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

function ShareBar(props: {
  readonly label: string;
  readonly segments: readonly { label: string; value: number; color: string }[];
  readonly aside?: string;
}) {
  const locale = useFormattingLocale();
  const visible = props.segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return null;

  return (
    <View className="gap-3 p-4">
      <View className="flex-row items-baseline justify-between gap-3">
        <Text className="text-sm text-foreground-muted">{props.label}</Text>
        {props.aside ? (
          <Text className="text-sm tabular-nums text-foreground-muted">{props.aside}</Text>
        ) : null}
      </View>
      <View className="h-2 flex-row gap-0.5">
        {visible.map((segment) => (
          <View
            key={segment.label}
            className="h-full rounded-sm"
            // Grow by percent share: flex-grow values summing under 1 leave part of the track empty.
            style={{ flex: (segment.value / total) * 100, backgroundColor: segment.color }}
          />
        ))}
      </View>
      <View className="flex-row flex-wrap gap-x-4 gap-y-1.5">
        {visible.map((segment) => (
          <View key={segment.label} className="flex-row items-center gap-1.5">
            <View className="size-2 rounded-sm" style={{ backgroundColor: segment.color }} />
            <Text className="text-sm text-foreground-muted">{segment.label}</Text>
            <Text className="text-sm tabular-nums text-foreground">
              {formatUsd(segment.value, locale)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function MetricCell(props: {
  readonly label: string;
  readonly value: string;
  readonly baselineValue?: string | undefined;
  readonly detail: string;
  readonly delta?: Parameters<typeof UsageDeltaBadge>[0]["delta"] | undefined;
  readonly locale?: string | undefined;
  readonly columns: number;
}) {
  return (
    <View className="gap-1 p-4" style={{ width: `${100 / props.columns}%` }}>
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      <Text className="text-xl font-t3-medium tabular-nums text-foreground">{props.value}</Text>
      {props.delta && props.locale ? (
        <UsageDeltaBadge delta={props.delta} locale={props.locale} compact />
      ) : null}
      {props.baselineValue ? (
        <Text className="text-xs tabular-nums text-foreground-muted">{props.baselineValue}</Text>
      ) : null}
      <Text className="text-xs text-foreground-tertiary">{props.detail}</Text>
    </View>
  );
}

function ModelsSection(props: {
  readonly merged: MergedUsage;
  readonly comparison?: UsageComparisonSummary | null | undefined;
  readonly metric: UsageChartMetric;
  readonly columns: 1 | 2;
  readonly tokensEfficiency: TokensViewEfficiency | null;
}) {
  const { merged, comparison, metric, tokensEfficiency } = props;
  const colors = useProviderColors();
  const gt = useGT();
  const locale = useFormattingLocale();
  if (comparison && comparison.models.length > 0 && comparison.costUsd.state !== "unavailable") {
    // Hermes lacks toSorted.
    const ordered = [...comparison.models].sort((a, b) => {
      const cost = (b.current?.costUsd ?? 0) - (a.current?.costUsd ?? 0);
      const tokens = (b.current?.totalTokens ?? 0) - (a.current?.totalTokens ?? 0);
      return metric === "cost" ? cost || tokens : tokens || cost;
    });
    return (
      <SettingsSection title={gt`By model`}>
        <View className="flex-row flex-wrap">
          {ordered.map((entry, index) => {
            const delta = metric === "cost" ? entry.cost : entry.tokens;
            const currentUnknown = entry.current !== null && isModelCostUnknown(entry.current);
            const baselineUnknown = entry.baseline !== null && isModelCostUnknown(entry.baseline);
            const baseText =
              metric === "tokens"
                ? formatTokens(entry.baseline?.totalTokens ?? 0, locale)
                : baselineUnknown
                  ? gt({ context: "model with no known price" })`Unpriced`
                  : formatUsd(entry.baseline?.costUsd ?? 0, locale);
            return (
              <View
                key={entry.key}
                className={cn(
                  "flex-row items-center gap-3 p-4",
                  index >= props.columns && "border-t border-border-subtle",
                  index % props.columns === 1 && "border-l border-border-subtle",
                )}
                style={{ width: `${100 / props.columns}%` }}
              >
                <View
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: colors[entry.provider] }}
                />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-base text-foreground" numberOfLines={1}>
                    {entry.model}
                  </Text>
                  <Text className="text-xs tabular-nums text-foreground-muted">
                    {gt`vs ${{ baseline: baseText }} baseline`}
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
                <View className="items-end gap-1">
                  <Text className="text-base tabular-nums text-foreground">
                    {metric === "tokens"
                      ? formatTokens(entry.current?.totalTokens ?? 0, locale)
                      : currentUnknown
                        ? gt({ context: "model with no known price" })`Unpriced`
                        : formatUsd(entry.current?.costUsd ?? 0, locale)}
                  </Text>
                  <UsageDeltaBadge delta={delta} locale={locale} compact />
                </View>
              </View>
            );
          })}
        </View>
      </SettingsSection>
    );
  }
  if (merged.models.length === 0) return null;

  // Hermes lacks toSorted.
  const ordered = [...merged.models].sort((a, b) =>
    metric === "cost"
      ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
      : b.totalTokens - a.totalTokens || b.costUsd - a.costUsd,
  );

  return (
    <SettingsSection title={gt`By model`}>
      <View className="flex-row flex-wrap">
        {ordered.map((model, index) => (
          <View
            key={`${model.provider}:${model.model}`}
            className={cn(
              "flex-row items-center gap-3 p-4",
              index >= props.columns && "border-t border-border-subtle",
              index % props.columns === 1 && "border-l border-border-subtle",
            )}
            style={{ width: `${100 / props.columns}%` }}
          >
            <View
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: colors[model.provider] }}
            />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-base text-foreground" numberOfLines={1}>
                {model.model}
              </Text>
              <Text className="text-sm text-foreground-muted">
                {metric === "tokens"
                  ? isModelCostUnknown(model)
                    ? gt`${{ share: formatPercent(model.tokenShare, undefined, locale) }} of tokens · no known rates`
                    : gt`${{ share: formatPercent(model.tokenShare, undefined, locale) }} of tokens · ${{ cost: formatUsd(model.costUsd, locale) }}`
                  : isModelCostUnknown(model)
                    ? gt`no known rates · ${{ tokens: formatTokens(model.totalTokens, locale) }} ${plural(
                        { n: Math.round(model.totalTokens) },
                        {
                          one: "token",
                          other: "tokens",
                        },
                      )}`
                    : gt`${{ share: formatPercent(model.costShare, undefined, locale) }} of cost · ${{ tokens: formatTokens(model.totalTokens, locale) }} ${plural(
                        { n: Math.round(model.totalTokens) },
                        {
                          one: "token",
                          other: "tokens",
                        },
                      )}`}
              </Text>
              {tokensEfficiency !== null ? (
                <ModelTokenEfficiencyLine
                  provider={model.provider}
                  model={model.model}
                  current={tokensEfficiency.current}
                />
              ) : null}
            </View>
            <Text className="text-base tabular-nums text-foreground">
              {metric === "tokens"
                ? formatTokens(model.totalTokens, locale)
                : isModelCostUnknown(model)
                  ? gt({ context: "model with no known price" })`Unpriced`
                  : formatUsd(model.costUsd, locale)}
            </Text>
          </View>
        ))}
      </View>
    </SettingsSection>
  );
}

function usageEnvironmentStatus(
  environment: EnvironmentUsageStatus,
  refreshing: boolean,
  resolve: MessageResolver,
): string {
  if (
    environment.summary &&
    !isCompatibleUsageContractVersion(environment.summary.contractVersion, USAGE_CONTRACT_VERSION)
  ) {
    return formatUsageContractMismatch(
      environment.label,
      {
        direction:
          environment.summary.contractVersion < USAGE_CONTRACT_VERSION
            ? "serverBehind"
            : "clientBehind",
      },
      resolve,
    );
  }
  if (environment.error)
    return environment.summary
      ? resolve(msg`${{ error: environment.error }} Showing saved totals.`)
      : environment.error;
  if (!environment.isConnected)
    return environment.summary
      ? resolve(msg("Disconnected · showing saved usage"))
      : resolve(msg("Waiting for connection…"));
  const progress = usageEnvironmentProgress(environment, refreshing);
  if (progress.phase === "loading") return resolve(msg("Loading usage…"));
  if (progress.phase === "stale") return resolve(msg("Updating usage…"));
  if (progress.phase === "partway")
    return updatingProvidersLabel(progress.providers, providerLabel, resolve);
  return resolve(msg("Usage up to date"));
}
