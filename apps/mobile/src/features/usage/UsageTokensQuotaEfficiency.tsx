import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type QuotaModelTokenEfficiency,
  type UsageProviderKind,
  type UsageQuotaHistory,
  type UsageQuotaWindowEfficiency,
} from "@t3tools/contracts";
import {
  QUOTA_TOKEN_EFFICIENCY_ESTIMATE_LABEL,
  QUOTA_TOKEN_EFFICIENCY_UNAVAILABLE_LABEL,
  formatDuration,
  formatQuotaModelTokenEfficiencyDisplay,
  formatQuotaTokenEfficiencyDisplay,
} from "@t3tools/shared/usageLimitsCopy";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { UsageQuotaComparisonRow } from "./UsageQuotaEfficiencyBlock";
import {
  groupProviderWindowEfficiencies,
  resolveModelEfficiencyForTokensView,
  type ProviderEfficiencyPoolGroup,
} from "./usageCompareState";
import { PROVIDER_LABEL } from "./usageProviders";

type QuotaHistoryByEnvironment = ReadonlyMap<
  EnvironmentId,
  { readonly history: UsageQuotaHistory | null }
>;

export interface TokensViewQuotaHistory {
  readonly historyByEnvironment: QuotaHistoryByEnvironment;
  readonly isPending: boolean;
}

interface TokensViewHistoryEntry {
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<UsageQuotaHistory, unknown> | null;
}

const NO_TOKENS_VIEW_HISTORY_ATOM: Atom.Atom<readonly TokensViewHistoryEntry[]> = Atom.make<
  readonly TokensViewHistoryEntry[]
>([]);

/**
 * Loads quota history with live window estimates and per-model estimates for one Tokens view
 * period, once per environment that grants diagnostics access.
 */
export function useTokensViewQuotaHistory(input: {
  readonly environmentIds: readonly EnvironmentId[];
  readonly bounds: { readonly sinceTime: string; readonly untilTime: string } | null;
  readonly active: boolean;
}): TokensViewQuotaHistory {
  const requestKey =
    input.active && input.bounds !== null && input.environmentIds.length > 0
      ? JSON.stringify([input.environmentIds, input.bounds.sinceTime, input.bounds.untilTime])
      : "";

  const historyAtom = useMemo((): Atom.Atom<readonly TokensViewHistoryEntry[]> => {
    if (requestKey.length === 0) return NO_TOKENS_VIEW_HISTORY_ATOM;
    const [environmentIds, sinceTime, untilTime] = JSON.parse(requestKey) as [
      EnvironmentId[],
      string,
      string,
    ];
    return Atom.make((get) =>
      environmentIds.map((environmentId) => {
        const session = get(environmentSession.sessionStateAtom(environmentId));
        if (!sessionHasScope(session, AuthDiagnosticsReadScope)) {
          return { environmentId, result: null };
        }
        return {
          environmentId,
          result: get(
            serverEnvironment.usageQuotaHistory({
              environmentId,
              input: {
                sinceTime,
                untilTime,
                includeSnapshots: false,
                includeTokenEfficiency: true,
                includeModelEfficiencies: true,
              },
            }),
          ),
        };
      }),
    );
  }, [requestKey]);

  const entries = useAtomValueWhileVisible(historyAtom, input.active);

  return useMemo(() => {
    const historyByEnvironment = new Map<
      EnvironmentId,
      { readonly history: UsageQuotaHistory | null }
    >();
    let isPending = false;
    for (const entry of entries) {
      if (entry.result === null) {
        historyByEnvironment.set(entry.environmentId, { history: null });
        continue;
      }
      const history = AsyncResult.getOrElse(entry.result, () => null);
      if (history === null && entry.result._tag !== "Failure") isPending = true;
      historyByEnvironment.set(entry.environmentId, { history });
    }
    return { historyByEnvironment, isPending };
  }, [entries]);
}

function InfoToggle(props: {
  readonly label: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ expanded: props.expanded }}
      hitSlop={10}
      onPress={props.onToggle}
      className="size-7 items-center justify-center rounded-full active:opacity-60"
    >
      <SymbolView
        name="info.circle"
        size={14}
        tintColorClassName={props.expanded ? "accent-icon" : "accent-icon-muted"}
      />
    </Pressable>
  );
}

interface ExplanationLine {
  readonly id: string;
  readonly text: string;
  readonly primary?: boolean;
}

function ExplanationBox(props: { readonly lines: readonly ExplanationLine[] }) {
  return (
    <View className="gap-1 rounded-xl bg-subtle px-3 py-2">
      {props.lines.map((line) => (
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
  );
}

function usePoolLabel(): (group: ProviderEfficiencyPoolGroup) => string | null {
  const gt = useGT();
  return (group) => {
    switch (group.poolKind) {
      case "gemini":
        return gt`Gemini`;
      case "thirdParty":
        return gt`Claude / GPT`;
      case "cursorAuto":
        return gt`Cursor Models`;
      case "cursorApi":
        return gt`Other Models`;
      case "opencodeGo":
        return gt`OpenCode Go`;
      case "claudeScoped":
        return group.poolSuffix;
      case "default":
        return null;
    }
  };
}

function useWindowShortLabel(): (entry: UsageQuotaWindowEfficiency) => string {
  const gt = useGT();
  const m = useMessages();
  return (entry) => {
    if (
      entry.windowKind === "session" &&
      (entry.windowDurationMins === 300 || entry.windowDurationMins === null)
    ) {
      return gt({ context: "five hour quota window, short" })`5h`;
    }
    if (
      entry.windowKind === "weekly" &&
      (entry.windowDurationMins === 10_080 || entry.windowDurationMins === null)
    ) {
      return gt({ context: "weekly quota window, short" })`Weekly`;
    }
    if (entry.windowDurationMins !== null && entry.windowDurationMins > 0) {
      return formatDuration(entry.windowDurationMins * 60_000, m);
    }
    return entry.windowLabel;
  };
}

function ProviderPoolLine(props: { readonly group: ProviderEfficiencyPoolGroup }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const poolLabel = usePoolLabel();
  const windowLabel = useWindowShortLabel();
  const [expanded, setExpanded] = useState(false);

  const items = props.group.entries.map((entry) => ({
    entry,
    label: windowLabel(entry),
    display: formatQuotaTokenEfficiencyDisplay(entry.tokenEfficiency, locale, m),
  }));
  const hasEstimate = items.some((item) => item.display.kind === "estimate");
  const pool = poolLabel(props.group);
  const prefix =
    pool !== null && props.group.environmentLabel !== null
      ? `${pool} (${props.group.environmentLabel})`
      : (pool ?? props.group.environmentLabel);
  const valuesText = items
    .map((item) =>
      item.display.kind === "estimate"
        ? `${item.label} ${item.display.valueText}`
        : `${item.label} ${item.display.label} (${item.display.reasonText})`,
    )
    .join(" · ");
  const tooltip = items[0]?.display.tooltip ?? "";

  return (
    <View className="gap-1">
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-start gap-1.5">
          <SymbolView
            name={hasEstimate ? "chart.bar.xaxis" : "slash.circle"}
            size={12}
            tintColorClassName={hasEstimate ? "accent-icon" : "accent-icon-muted"}
          />
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            <Text className="font-t3-medium text-foreground">
              {m(
                hasEstimate
                  ? QUOTA_TOKEN_EFFICIENCY_ESTIMATE_LABEL
                  : QUOTA_TOKEN_EFFICIENCY_UNAVAILABLE_LABEL,
              )}
            </Text>
            {prefix !== null ? ` · ${prefix}` : null}
            {": "}
            <Text className="tabular-nums text-foreground">{valuesText}</Text>
          </Text>
        </View>
        <InfoToggle
          label={gt`How provider window estimates are calculated`}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      </View>
      {expanded ? (
        <ExplanationBox
          lines={[
            { id: "tooltip", text: tooltip, primary: true },
            ...items.map((item) => ({
              id: `${item.entry.scopeTargetKey}:${item.entry.windowId}`,
              text:
                item.display.kind === "estimate"
                  ? `${item.entry.windowLabel}: ${item.display.valueText}`
                  : `${item.entry.windowLabel}: ${item.display.reasonText}`,
            })),
          ]}
        />
      ) : null}
    </View>
  );
}

/** Live tokens/1% estimates per quota window under a provider row in the Tokens view. */
export function ProviderWindowEfficiencyLines(props: {
  readonly provider: UsageProviderKind;
  readonly quotaHistory: TokensViewQuotaHistory;
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
}) {
  const groups = groupProviderWindowEfficiencies(
    props.provider,
    props.quotaHistory.historyByEnvironment,
    props.environmentLabels,
  );
  if (groups.length === 0) return null;
  return (
    <View className="gap-1">
      {groups.map((group) => (
        <ProviderPoolLine key={group.key} group={group} />
      ))}
    </View>
  );
}

function ModelEfficiencyValue(props: {
  readonly efficiency: QuotaModelTokenEfficiency;
  readonly prefix?: string;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const display = formatQuotaModelTokenEfficiencyDisplay(props.efficiency, locale, m);
  return (
    <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
      <SymbolView
        name={display.kind === "estimate" ? "chart.bar.xaxis" : "slash.circle"}
        size={12}
        tintColorClassName={display.kind === "estimate" ? "accent-icon" : "accent-icon-muted"}
      />
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
        {props.prefix !== undefined ? `${props.prefix} ` : null}
        {display.kind === "estimate" ? (
          <Text className="font-t3-medium tabular-nums text-foreground">{display.valueText}</Text>
        ) : (
          `${display.label} · ${display.reasonText}`
        )}
      </Text>
    </View>
  );
}

/**
 * Tokens / 1% of one model in the Tokens view, measured only over intervals where that model
 * drew the quota pool on its own. With Compare on, shows both periods and the change.
 */
export function ModelTokenEfficiencyLine(props: {
  readonly provider: UsageProviderKind;
  readonly model: string;
  readonly current: TokensViewQuotaHistory;
  readonly baseline?: TokensViewQuotaHistory | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [expanded, setExpanded] = useState(false);

  const resolved = resolveModelEfficiencyForTokensView({
    provider: props.provider,
    model: props.model,
    currentHistoryByEnvironment: props.current.historyByEnvironment,
    baselineHistoryByEnvironment: props.baseline?.historyByEnvironment,
  });

  if (resolved.primary === null && props.current.isPending) {
    return (
      <View className="flex-row items-center gap-1.5">
        <SymbolView name="clock" size={12} tintColorClassName="accent-icon-muted" />
        <Text className="text-xs text-foreground-muted">{gt`Estimating token rate…`}</Text>
      </View>
    );
  }

  const display = formatQuotaModelTokenEfficiencyDisplay(resolved.efficiency, locale, m);
  const explanation: ExplanationLine[] = [{ id: "tooltip", text: display.tooltip, primary: true }];
  if (resolved.primary !== null) {
    explanation.push({
      id: "scope",
      text: `${PROVIDER_LABEL[props.provider]} · ${resolved.primary.windowLabel}`,
    });
    if (resolved.efficiency.kind === "estimate") {
      explanation.push({
        id: "intervals",
        text: gt`Pure intervals: ${{ pure: resolved.efficiency.pureIntervals }} / ${{ total: resolved.efficiency.totalIntervals }}`,
      });
    }
  }
  for (const other of resolved.otherWindows) {
    const otherDisplay = formatQuotaModelTokenEfficiencyDisplay(other.tokenEfficiency, locale, m);
    explanation.push({
      id: `${other.scopeTargetKey}:${other.windowId}`,
      text:
        otherDisplay.kind === "estimate"
          ? `${other.windowLabel}: ${otherDisplay.valueText}`
          : `${other.windowLabel}: ${otherDisplay.label} (${otherDisplay.reasonText})`,
    });
  }

  const baselinePending =
    props.baseline !== undefined && props.baseline.isPending && resolved.comparison !== null;

  return (
    <View className="gap-1">
      <View className="flex-row items-center justify-between gap-2">
        <ModelEfficiencyValue
          efficiency={resolved.efficiency}
          prefix={gt({ context: "tokens per one percent of quota, column label" })`Tokens / 1%:`}
        />
        <InfoToggle
          label={gt`Model token efficiency details`}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      </View>
      {expanded ? <ExplanationBox lines={explanation} /> : null}
      {resolved.comparison !== null && resolved.baselineEfficiency !== null ? (
        baselinePending ? (
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="clock" size={12} tintColorClassName="accent-icon-muted" />
            <Text className="text-xs text-foreground-muted">{gt`Loading baseline estimate…`}</Text>
          </View>
        ) : (
          <UsageQuotaComparisonRow comparison={resolved.comparison} />
        )
      ) : null}
    </View>
  );
}
