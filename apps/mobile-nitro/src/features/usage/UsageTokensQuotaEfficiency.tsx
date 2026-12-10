import { useAtomValue } from "@effect/atom-react";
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
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { environmentSession, serverEnvironment, sessionHasScope } from "../../state/server.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  UsageQuotaComparisonRow,
  useQuotaEfficiencyOptions,
} from "./UsageQuotaEfficiencyBlock.tsx";
import {
  groupProviderWindowEfficiencies,
  resolveModelEfficiencyForTokensView,
  type ProviderEfficiencyPoolGroup,
} from "./usageCompareState.ts";
import { PROVIDER_LABEL } from "./usageProviders.ts";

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

  const entries = useAtomValue(historyAtom);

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

function InfoToggle(props: { readonly expanded: boolean; readonly onToggle: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onToggle}
      layout={{ minWidth: 28, minHeight: 28, alignItems: "center", justifyContent: "center" }}
      style={props.expanded ? { background: theme.subtle, cornerRadius: 14 } : undefined}
    >
      <Icon name="info.circle" size={14} color={props.expanded ? theme.icon : theme.iconMuted} />
    </Pressable>
  );
}

interface ExplanationLine {
  readonly id: string;
  readonly text: string;
  readonly primary?: boolean;
}

function ExplanationBox(props: { readonly lines: readonly ExplanationLine[] }) {
  const theme = useTheme();
  return (
    <View
      layout={{ gap: 4, paddingLeft: 10, paddingRight: 10, paddingTop: 8, paddingBottom: 8 }}
      style={{ background: theme.subtle, cornerRadius: 12 }}
    >
      {props.lines.map((line) => (
        <Text
          key={line.id}
          fontSize={12}
          color={line.primary ? theme.foreground : theme.muted}
          numberOfLines={0}
        >
          {line.text}
        </Text>
      ))}
    </View>
  );
}

const ROW_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
} as const;

function usePoolLabel(): (group: ProviderEfficiencyPoolGroup) => string | null {
  const m = useMessages();
  return (group) => {
    switch (group.poolKind) {
      case "gemini":
        return m(msg`Gemini`);
      case "thirdParty":
        return m(msg`Claude / GPT`);
      case "cursorAuto":
        return m(msg`Cursor Models`);
      case "cursorApi":
        return m(msg`Other Models`);
      case "opencodeGo":
        return m(msg`OpenCode Go`);
      case "claudeScoped":
        return group.poolSuffix;
      case "default":
        return null;
    }
  };
}

function useWindowShortLabel(): (entry: UsageQuotaWindowEfficiency) => string {
  const m = useMessages();
  return (entry) => {
    if (
      entry.windowKind === "session" &&
      (entry.windowDurationMins === 300 || entry.windowDurationMins === null)
    ) {
      return m(msg({ context: "five hour quota window, short" })`5h`);
    }
    if (
      entry.windowKind === "weekly" &&
      (entry.windowDurationMins === 10_080 || entry.windowDurationMins === null)
    ) {
      return m(msg({ context: "weekly quota window, short" })`Weekly`);
    }
    if (entry.windowDurationMins !== null && entry.windowDurationMins > 0) {
      return formatDuration(entry.windowDurationMins * 60_000, m);
    }
    return entry.windowLabel;
  };
}

function ProviderPoolLine(props: { readonly group: ProviderEfficiencyPoolGroup }) {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const poolLabel = usePoolLabel();
  const windowLabel = useWindowShortLabel();
  const options = useQuotaEfficiencyOptions();
  const [expanded, setExpanded] = useState(false);

  const items = props.group.entries.map((entry) => ({
    entry,
    label: windowLabel(entry),
    display: formatQuotaTokenEfficiencyDisplay(entry.tokenEfficiency, locale, m, options),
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
        ? `${item.label} ${item.display.valueText}${item.display.costText === null ? "" : ` · ${item.display.costText}`}`
        : `${item.label} ${item.display.label} (${item.display.reasonText})`,
    )
    .join(" · ");
  const statusLabel = m(
    hasEstimate ? QUOTA_TOKEN_EFFICIENCY_ESTIMATE_LABEL : QUOTA_TOKEN_EFFICIENCY_UNAVAILABLE_LABEL,
  );
  const tooltip = items[0]?.display.tooltip ?? "";
  const spentLabel = m(msg({ context: "cost recorded in the quota window" })`Spent: `);

  return (
    <View layout={{ gap: 4 }}>
      <View layout={ROW_LAYOUT}>
        <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon
            name={hasEstimate ? "chart.bar.xaxis" : "slash.circle"}
            size={12}
            color={hasEstimate ? theme.icon : theme.iconMuted}
          />
          <Text fontSize={12} color={theme.muted} numberOfLines={0} layout={{ flex: 1 }}>
            {`${statusLabel}${prefix !== null ? ` · ${prefix}` : ""}: ${valuesText}`}
          </Text>
        </View>
        <InfoToggle expanded={expanded} onToggle={() => setExpanded((value) => !value)} />
      </View>
      {expanded ? (
        <ExplanationBox
          lines={[
            { id: "tooltip", text: tooltip, primary: true },
            ...items.flatMap((item) => {
              const id = `${item.entry.scopeTargetKey}:${item.entry.windowId}`;
              if (item.display.kind !== "estimate") {
                return [{ id, text: `${item.entry.windowLabel}: ${item.display.reasonText}` }];
              }
              return [
                { id, text: `${item.entry.windowLabel}: ${item.display.valueText}` },
                {
                  id: `${id}:cost`,
                  text:
                    item.display.spentText === null
                      ? item.display.rateText
                      : `${spentLabel}${item.display.spentText} · ${item.display.rateText}`,
                },
              ];
            }),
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
    <View layout={{ gap: 4 }}>
      {groups.map((group) => (
        <ProviderPoolLine key={group.key} group={group} />
      ))}
    </View>
  );
}

function ModelEfficiencyValue(props: {
  readonly efficiency: QuotaModelTokenEfficiency;
  readonly prefix: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const options = useQuotaEfficiencyOptions();
  const display = formatQuotaModelTokenEfficiencyDisplay(props.efficiency, locale, m, options);
  return (
    <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Icon
        name={display.kind === "estimate" ? "chart.bar.xaxis" : "slash.circle"}
        size={12}
        color={display.kind === "estimate" ? theme.icon : theme.iconMuted}
      />
      <Text
        fontSize={12}
        {...(display.kind === "estimate" ? { fontWeight: "medium" as const } : {})}
        color={display.kind === "estimate" ? theme.foreground : theme.muted}
        numberOfLines={0}
        layout={{ flex: 1 }}
      >
        {display.kind === "estimate"
          ? `${props.prefix} ${display.valueText}${display.costText === null ? "" : ` · ${display.costText}`}`
          : `${props.prefix} ${display.label} · ${display.reasonText}`}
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
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const options = useQuotaEfficiencyOptions();
  const [expanded, setExpanded] = useState(false);

  const resolved = resolveModelEfficiencyForTokensView({
    provider: props.provider,
    model: props.model,
    currentHistoryByEnvironment: props.current.historyByEnvironment,
    baselineHistoryByEnvironment: props.baseline?.historyByEnvironment,
  });

  if (resolved.primary === null && props.current.isPending) {
    return (
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="clock" size={12} color={theme.iconMuted} />
        <Text fontSize={12} color={theme.muted}>
          {m(msg("Estimating token rate…"))}
        </Text>
      </View>
    );
  }

  const display = formatQuotaModelTokenEfficiencyDisplay(resolved.efficiency, locale, m, options);
  const spentLabel = m(msg({ context: "cost recorded in the quota window" })`Spent: `);
  const explanation: ExplanationLine[] = [{ id: "tooltip", text: display.tooltip, primary: true }];
  if (resolved.primary !== null) {
    explanation.push({
      id: "scope",
      text: `${PROVIDER_LABEL[props.provider]} · ${resolved.primary.windowLabel}`,
    });
    if (resolved.efficiency.kind === "estimate") {
      explanation.push({
        id: "intervals",
        text: m(
          msg`Pure intervals: ${{ pure: resolved.efficiency.pureIntervals }} / ${{ total: resolved.efficiency.totalIntervals }}`,
        ),
      });
    }
    if (display.kind === "estimate") {
      explanation.push({
        id: "cost",
        text:
          display.spentText === null
            ? display.rateText
            : `${spentLabel}${display.spentText} · ${display.rateText}`,
      });
    }
  }
  for (const other of resolved.otherWindows) {
    const otherDisplay = formatQuotaModelTokenEfficiencyDisplay(
      other.tokenEfficiency,
      locale,
      m,
      options,
    );
    explanation.push({
      id: `${other.scopeTargetKey}:${other.windowId}`,
      text:
        otherDisplay.kind === "estimate"
          ? `${other.windowLabel}: ${otherDisplay.valueText}`
          : `${other.windowLabel}: ${otherDisplay.label} (${otherDisplay.reasonText})`,
    });
    if (otherDisplay.kind === "estimate") {
      explanation.push({
        id: `${other.scopeTargetKey}:${other.windowId}:cost`,
        text:
          otherDisplay.spentText === null
            ? otherDisplay.rateText
            : `${spentLabel}${otherDisplay.spentText} · ${otherDisplay.rateText}`,
      });
    }
  }

  const baselinePending =
    props.baseline !== undefined && props.baseline.isPending && resolved.comparison !== null;

  return (
    <View layout={{ gap: 4 }}>
      <View layout={ROW_LAYOUT}>
        <ModelEfficiencyValue
          efficiency={resolved.efficiency}
          prefix={m(
            msg({ context: "tokens per one percent of quota, column label" })`Tokens / 1%:`,
          )}
        />
        <InfoToggle expanded={expanded} onToggle={() => setExpanded((value) => !value)} />
      </View>
      {expanded ? <ExplanationBox lines={explanation} /> : null}
      {resolved.comparison !== null && resolved.baselineEfficiency !== null ? (
        baselinePending ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="clock" size={12} color={theme.iconMuted} />
            <Text fontSize={12} color={theme.muted}>
              {m(msg("Loading baseline estimate…"))}
            </Text>
          </View>
        ) : (
          <UsageQuotaComparisonRow comparison={resolved.comparison} />
        )
      ) : null}
    </View>
  );
}
