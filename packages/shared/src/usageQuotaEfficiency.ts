// @effect-diagnostics globalDate:off -- Quota window bounds derive exact UTC instants via DateTime/Date.parse from ISO strings and numeric timestamps.
import type {
  EnvironmentId,
  QuotaTokenEfficiency,
  QuotaTokenEfficiencyUnavailableReason,
  UsageProviderKind,
  UsageQuotaCycleCompleteness,
  UsageQuotaHistory,
  UsageQuotaWindowEfficiency,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const QUOTA_MIN_PERCENT_USED = 1;
const QUOTA_MILLION_TOKENS = 1_000_000;
const QUOTA_THOUSAND_TOKENS = 1_000;
const QUOTA_MILLION_UNIT_THRESHOLD = 100_000; // 0.1M tokens per 1%

const MINUTE_MS = 60_000;

export interface QuotaWindowScope {
  readonly driver: string;
  readonly provider: UsageProviderKind;
  readonly windowId: string;
  readonly modelIds?: ReadonlyArray<string> | undefined;
  readonly providerIds?: ReadonlyArray<string> | undefined;
}

export type ResolveQuotaWindowBoundsInput =
  | {
      readonly mode: "current";
      readonly resetsAt: string | null | undefined;
      readonly windowDurationMins: number | null | undefined;
      readonly nowMs: number;
    }
  | {
      readonly mode: "cycle";
      readonly resetsAt: string | null | undefined;
      readonly windowDurationMins: number | null | undefined;
      readonly closedAt: string | null | undefined;
      readonly completeness: UsageQuotaCycleCompleteness;
    };

export type ResolvedQuotaWindowBounds =
  | {
      readonly ok: true;
      readonly windowStartMs: number;
      readonly windowEndMs: number;
      readonly windowStart: string;
      readonly windowEnd: string;
    }
  | {
      readonly ok: false;
      readonly reason: Extract<
        QuotaTokenEfficiencyUnavailableReason,
        "incomplete_history" | "window_unknown"
      >;
    };

export interface QuotaTokenRecordInput {
  readonly provider: UsageProviderKind;
  readonly timestampMs: number;
  readonly model: string;
  readonly rateModel?: string | undefined;
  readonly tokens: number;
  readonly accountId?: string | null | undefined;
  readonly tokensUnknown?: boolean | undefined;
}

export interface ComputeQuotaTokenEfficiencyInput {
  readonly scope: QuotaWindowScope;
  readonly bounds: ResolveQuotaWindowBoundsInput;
  readonly usedPercent: number | null | undefined;
  readonly accountId?: string | null | undefined;
  readonly accountMismatch?: boolean | undefined;
  readonly tokenRecordsMissing?: boolean | undefined;
  readonly hasUnknownTokenRecords?: boolean | undefined;
  readonly records: ReadonlyArray<QuotaTokenRecordInput>;
}

export interface FormattedQuotaTokensPerPercent {
  readonly value: string;
  readonly unit: "M" | "K";
  readonly text: string;
}

export interface QuotaEfficiencyTargetLookup {
  readonly environmentId: EnvironmentId;
  readonly scopeTargetKey: string;
  readonly accountLabel: string;
  readonly windowId: string;
}

export interface ResolvedQuotaTargetEfficiency {
  readonly environmentId: EnvironmentId;
  readonly scopeTargetKey: string;
  readonly accountLabel: string;
  readonly windowId: string;
  readonly entry: UsageQuotaWindowEfficiency;
}

function parseIsoEpochMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatUtcIso(ms: number): string | null {
  const made = DateTime.make(ms);
  return made._tag === "Some" ? DateTime.formatIso(made.value) : null;
}

/**
 * Resolves exact half-open quota window boundaries `[windowStart, windowEnd)`.
 * `windowStart` is derived strictly from `resetsAt - windowDurationMins * 60_000`
 * and never guesses when duration or reset time is absent.
 */
export function resolveQuotaWindowBounds(
  input: ResolveQuotaWindowBoundsInput,
): ResolvedQuotaWindowBounds {
  if (input.mode === "cycle") {
    if (input.completeness !== "complete") {
      return { ok: false, reason: "incomplete_history" };
    }
    const closedMs = parseIsoEpochMs(input.closedAt);
    if (closedMs === null) {
      return { ok: false, reason: "incomplete_history" };
    }
    const resetMs = parseIsoEpochMs(input.resetsAt);
    if (
      resetMs === null ||
      typeof input.windowDurationMins !== "number" ||
      !Number.isFinite(input.windowDurationMins) ||
      input.windowDurationMins <= 0
    ) {
      return { ok: false, reason: "window_unknown" };
    }
    const windowStartMs = resetMs - input.windowDurationMins * MINUTE_MS;
    const windowEndMs = Math.min(closedMs, resetMs);
    if (
      !Number.isFinite(windowStartMs) ||
      !Number.isFinite(windowEndMs) ||
      windowEndMs <= windowStartMs
    ) {
      return { ok: false, reason: "window_unknown" };
    }
    const windowStart = formatUtcIso(windowStartMs);
    const windowEnd = formatUtcIso(windowEndMs);
    if (windowStart === null || windowEnd === null) {
      return { ok: false, reason: "window_unknown" };
    }
    return { ok: true, windowStartMs, windowEndMs, windowStart, windowEnd };
  }

  if (!Number.isFinite(input.nowMs)) {
    return { ok: false, reason: "window_unknown" };
  }
  const resetMs = parseIsoEpochMs(input.resetsAt);
  if (
    resetMs === null ||
    typeof input.windowDurationMins !== "number" ||
    !Number.isFinite(input.windowDurationMins) ||
    input.windowDurationMins <= 0
  ) {
    return { ok: false, reason: "window_unknown" };
  }
  const windowStartMs = resetMs - input.windowDurationMins * MINUTE_MS;
  const windowEndMs = Math.min(input.nowMs, resetMs);
  if (
    !Number.isFinite(windowStartMs) ||
    !Number.isFinite(windowEndMs) ||
    windowEndMs <= windowStartMs
  ) {
    return { ok: false, reason: "window_unknown" };
  }
  const windowStart = formatUtcIso(windowStartMs);
  const windowEnd = formatUtcIso(windowEndMs);
  if (windowStart === null || windowEnd === null) {
    return { ok: false, reason: "window_unknown" };
  }
  return { ok: true, windowStartMs, windowEndMs, windowStart, windowEnd };
}

const claudeScopeToken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");

/**
 * Matches a token record's `(provider, model)` against the quota window's pool/model scope.
 * Enforces provider equality, optional explicit `modelIds`/`providerIds` constraints, and
 * driver-specific pooled/scoped quota buckets.
 */
export function doesQuotaWindowMatchModel(
  scope: QuotaWindowScope,
  provider: UsageProviderKind,
  model: string,
  rateModel?: string,
): boolean {
  if (provider !== scope.provider) return false;
  const trimmedModel = model.trim();
  if (scope.modelIds !== undefined && !scope.modelIds.includes(trimmedModel)) {
    return false;
  }
  if (scope.providerIds !== undefined) {
    const slash = trimmedModel.indexOf("/");
    const modelProvider = slash > 0 ? trimmedModel.slice(0, slash) : trimmedModel;
    if (!scope.providerIds.includes(modelProvider)) {
      return false;
    }
  }
  switch (scope.driver) {
    case "claudeAgent": {
      const prefix = "seven_day_";
      if (!scope.windowId.startsWith(prefix)) return true;
      return claudeScopeToken(trimmedModel).includes(scope.windowId.slice(prefix.length));
    }
    case "cursor": {
      if (scope.windowId === "autoPercentUsed") {
        return /^(auto|default|grok|composer)/.test(trimmedModel);
      }
      if (scope.windowId === "apiPercentUsed") {
        return !/^(auto|default|grok|composer)/.test(trimmedModel);
      }
      return true;
    }
    case "antigravity": {
      const bare = trimmedModel.replace(/^[^/]+\//, "");
      if (scope.windowId.startsWith("gemini-")) {
        return bare.startsWith("gemini-");
      }
      if (scope.windowId.startsWith("3p-")) {
        return bare.startsWith("claude-") || bare.startsWith("gpt-");
      }
      return true;
    }
    case "opencode": {
      if (scope.windowId.startsWith("go_")) {
        return (
          trimmedModel.startsWith("opencode-go/") || rateModel?.startsWith("opencode_go/") === true
        );
      }
      return true;
    }
    default:
      return true;
  }
}

/**
 * Pure computation of estimated tokens consumed per 1% of quota for a single window or cycle.
 * Returns `{ kind: "unavailable", reason }` whenever data is too noisy (< 1 pp), ambiguous,
 * incomplete, missing, or has 0 T3-recorded tokens for nonzero quota spend.
 */
export function computeQuotaTokenEfficiency(
  input: ComputeQuotaTokenEfficiencyInput,
): QuotaTokenEfficiency {
  const bounds = resolveQuotaWindowBounds(input.bounds);
  if (!bounds.ok) {
    return { kind: "unavailable", reason: bounds.reason };
  }
  if (input.accountMismatch === true) {
    return { kind: "unavailable", reason: "account_mismatch" };
  }
  if (input.tokenRecordsMissing === true) {
    return { kind: "unavailable", reason: "tokens_missing" };
  }
  if (
    typeof input.usedPercent !== "number" ||
    !Number.isFinite(input.usedPercent) ||
    input.usedPercent < QUOTA_MIN_PERCENT_USED
  ) {
    return { kind: "unavailable", reason: "below_min_percent" };
  }

  const percentUsed = Math.min(100, input.usedPercent);
  let tokens = 0;
  let sawUnknownTokens = input.hasUnknownTokenRecords === true;

  for (const record of input.records) {
    if (
      !Number.isFinite(record.timestampMs) ||
      record.timestampMs < bounds.windowStartMs ||
      record.timestampMs >= bounds.windowEndMs
    ) {
      continue;
    }
    if (
      input.accountId !== undefined &&
      record.accountId !== undefined &&
      record.accountId !== input.accountId
    ) {
      continue;
    }
    if (!doesQuotaWindowMatchModel(input.scope, record.provider, record.model, record.rateModel)) {
      continue;
    }
    if (
      record.tokensUnknown === true ||
      typeof record.tokens !== "number" ||
      !Number.isFinite(record.tokens) ||
      record.tokens < 0
    ) {
      sawUnknownTokens = true;
      continue;
    }
    tokens += record.tokens;
  }

  if (sawUnknownTokens) {
    return { kind: "unavailable", reason: "tokens_missing" };
  }
  if (!Number.isFinite(tokens) || tokens <= 0) {
    return { kind: "unavailable", reason: "usage_outside_t3" };
  }

  const tokensPerPercent = tokens / percentUsed;
  if (!Number.isFinite(tokensPerPercent) || tokensPerPercent <= 0) {
    return { kind: "unavailable", reason: "tokens_missing" };
  }

  return {
    kind: "estimate",
    tokensPerPercent,
    tokens,
    percentUsed,
    windowStart: bounds.windowStart,
    windowEnd: bounds.windowEnd,
  };
}

const EFFICIENCY_FORMATTERS = new Map<string, Intl.NumberFormat>();

function oneDecimalFormatter(locale: string | undefined): Intl.NumberFormat {
  const resolved = locale === undefined || locale === "en" ? "en-US" : locale;
  const cached = EFFICIENCY_FORMATTERS.get(resolved);
  if (cached !== undefined) return cached;
  const created = new Intl.NumberFormat(resolved, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
    useGrouping: false,
  });
  if (EFFICIENCY_FORMATTERS.size >= 16) EFFICIENCY_FORMATTERS.clear();
  EFFICIENCY_FORMATTERS.set(resolved, created);
  return created;
}

function formatRoundedTenth(scaled: number, locale?: string): string {
  const rounded = Math.round(scaled * 10) / 10;
  return oneDecimalFormatter(locale).format(rounded);
}

/**
 * Formats positive `tokensPerPercent` as `~<value><M|K> tokens / 1%`.
 * Uses `M` when `tokensPerPercent >= 0.1M` (`100_000`) and `K` below `0.1M`.
 * Guarantees `0`, `Infinity`, and `NaN` are never returned.
 */
export function formatQuotaTokensPerPercent(
  tokensPerPercent: number,
  locale?: string,
): FormattedQuotaTokensPerPercent | null {
  if (
    typeof tokensPerPercent !== "number" ||
    !Number.isFinite(tokensPerPercent) ||
    tokensPerPercent <= 0
  ) {
    return null;
  }
  const scaledK = tokensPerPercent / QUOTA_THOUSAND_TOKENS;
  const useMillion =
    tokensPerPercent >= QUOTA_MILLION_UNIT_THRESHOLD || Math.round(scaledK * 10) / 10 >= 100;
  if (useMillion) {
    const scaledM = tokensPerPercent / QUOTA_MILLION_TOKENS;
    const roundedM = Math.max(0.1, Math.round(scaledM * 10) / 10);
    const value = oneDecimalFormatter(locale).format(roundedM);
    return { value, unit: "M", text: `~${value}M tokens / 1%` };
  }
  const roundedK = Math.round(scaledK * 10) / 10;
  if (roundedK < 0.1) {
    const floorValue = oneDecimalFormatter(locale).format(0.1);
    return { value: `<${floorValue}`, unit: "K", text: `~<${floorValue}K tokens / 1%` };
  }
  const value = formatRoundedTenth(scaledK, locale);
  return { value, unit: "K", text: `~${value}K tokens / 1%` };
}

/**
 * Resolves live `UsageQuotaWindowEfficiency` entries matching the given account/window targets
 * from per-environment `UsageQuotaHistory` payloads. Keeps distinct accounts separate.
 */
export function selectWindowTokenEfficiencies(
  targets: ReadonlyArray<QuotaEfficiencyTargetLookup>,
  quotaHistoryByEnvironment: ReadonlyMap<
    EnvironmentId,
    { readonly history: UsageQuotaHistory | null }
  >,
): ReadonlyArray<ResolvedQuotaTargetEfficiency> {
  const resolved: ResolvedQuotaTargetEfficiency[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const dedupeKey = `${target.environmentId}\0${target.scopeTargetKey}\0${target.windowId}`;
    if (seen.has(dedupeKey)) continue;
    const history = quotaHistoryByEnvironment.get(target.environmentId)?.history ?? null;
    if (history === null || history.windowEfficiencies === undefined) continue;
    const match = history.windowEfficiencies.find(
      (entry) =>
        entry.scopeTargetKey === target.scopeTargetKey && entry.windowId === target.windowId,
    );
    if (match === undefined) continue;
    seen.add(dedupeKey);
    resolved.push({
      environmentId: target.environmentId,
      scopeTargetKey: target.scopeTargetKey,
      accountLabel: target.accountLabel,
      windowId: target.windowId,
      entry: match,
    });
  }
  return resolved;
}
