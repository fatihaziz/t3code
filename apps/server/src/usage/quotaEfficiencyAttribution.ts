import {
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  UsageReadError,
  type HttpQuotaAccount,
  type QuotaTokenEfficiency,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type ServerSettings,
  type UsageLimitSourceAccount,
  type UsageLimitSourceSnapshot,
  type UsageProviderKind,
  type UsageQuotaCycle,
  type UsageQuotaHistory,
  type UsageQuotaHistoryInput,
  type UsageQuotaHistoryScope,
  type UsageQuotaSourceKind,
  type UsageQuotaWindowEfficiency,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { providersWithLimits } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { usageProviderForDriver } from "@t3tools/shared/usageFormat";
import {
  computeQuotaTokenEfficiency,
  QUOTA_MIN_PERCENT_USED,
  resolveQuotaWindowBounds,
  type QuotaTokenRecordInput,
  type ResolvedQuotaWindowBounds,
} from "@t3tools/shared/usageQuotaEfficiency";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as ServerSettingsService from "../serverSettings.ts";

import {
  hasEnabledAllowedManagedCodex,
  providerScopeTargetKey,
  usageLimitSourceScopeTargetKey,
} from "./usageCachePurge.ts";
import {
  identitiesConflict,
  normalizeIdentityFields,
  serializeIdentityFields,
  type IdentityFields,
} from "./UsageQuotaHistoryService.ts";
import type {
  UsageAttributedRecord,
  UsageAttributedSource,
  UsageTokenAttributionInput,
} from "./UsageService.ts";

export interface QuotaEfficiencyAttributionDeps {
  readonly usageQuotaHistory: {
    readonly getHistory: (
      input?: UsageQuotaHistoryInput,
    ) => Effect.Effect<UsageQuotaHistory, UsageReadError>;
  };
  readonly usage: {
    readonly queryTokenAttribution: (input: UsageTokenAttributionInput) => Effect.Effect<
      {
        readonly records: ReadonlyArray<UsageAttributedRecord>;
        readonly sources: ReadonlyArray<UsageAttributedSource>;
        readonly dirsByInstanceId: ReadonlyMap<ProviderInstanceId, ReadonlyArray<string>>;
      },
      UsageReadError
    >;
  };
  readonly providerRegistry: {
    readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  };
  readonly usageLimitSources: {
    readonly current: Effect.Effect<ReadonlyArray<UsageLimitSourceSnapshot>>;
  };
  readonly serverSettings: {
    readonly getSettings: ServerSettingsService.ServerSettingsService["Service"]["getSettings"];
  };
}

interface ScopeOwnerContext {
  readonly scopeTargetKey: string;
  readonly driver: ProviderDriverKind;
  readonly usageProvider: UsageProviderKind | null;
  readonly attributedInstanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly liveIdentity: IdentityFields | null;
  readonly ownerAmbiguous: boolean;
  readonly tokenRecordsMissing: boolean;
}

interface LiveWindowTarget {
  readonly sourceKind: UsageQuotaSourceKind;
  readonly scopeTargetKey: string;
  readonly driver: ProviderDriverKind;
  readonly checkedAtMs: number;
  readonly window: ServerProviderUsageWindow | (typeof HttpQuotaAccount.Type)["windows"][number];
  readonly identity: IdentityFields | null;
}

const PROVIDER_SCOPE_PREFIX = "provider:";
const LIMIT_SOURCE_SCOPE_PREFIX = "usageLimitSource:";
const CODEX_CLI_SOURCE_ID = "codex-cli";

const decodeIdentityFingerprint = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      email: Schema.NullOr(Schema.String),
      workspaceId: Schema.NullOr(Schema.String),
      credentialFingerprint: Schema.NullOr(Schema.String),
    }),
  ),
);

function parseIdentityFingerprint(raw: string | null | undefined): IdentityFields | null {
  if (!raw) return null;
  const decoded = decodeIdentityFingerprint(raw);
  if (Option.isNone(decoded)) return null;
  const parsed = normalizeIdentityFields({
    email: decoded.value.email ?? undefined,
    workspaceId: decoded.value.workspaceId ?? undefined,
    credentialFingerprint: decoded.value.credentialFingerprint ?? undefined,
  });
  return hasAnyIdentity(parsed) ? parsed : null;
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeIso(value: string | null | undefined): string | null {
  const ms = parseIsoMs(value);
  return ms === null ? null : DateTime.formatIso(DateTime.makeUnsafe(ms));
}

function hasAnyIdentity(identity: IdentityFields | null): identity is IdentityFields {
  return (
    identity !== null &&
    (identity.email !== null ||
      identity.workspaceId !== null ||
      identity.credentialFingerprint !== null)
  );
}

function sameVerifiedIdentity(a: IdentityFields | null, b: IdentityFields | null): boolean {
  if (!hasAnyIdentity(a) || !hasAnyIdentity(b)) return false;
  if (identitiesConflict(serializeIdentityFields(a), b)) return false;
  return (
    (a.email !== null && a.email === b.email) ||
    (a.workspaceId !== null && a.workspaceId === b.workspaceId) ||
    (a.credentialFingerprint !== null && a.credentialFingerprint === b.credentialFingerprint)
  );
}

function isInstanceAllowedAndEnabled(
  instanceId: ProviderInstanceId,
  settings: ServerSettings,
): boolean {
  const configured = settings.providerInstances[instanceId];
  return (
    configured !== undefined &&
    configured.usageAccess === "allowed" &&
    resolveProviderInstanceEnabled(configured)
  );
}

function isManagedCodexInstance(instanceId: ProviderInstanceId, settings: ServerSettings): boolean {
  const instance = settings.providerInstances[instanceId];
  return (
    instance !== undefined &&
    instance.driver === "codex" &&
    instance.usageAccess === "allowed" &&
    resolveProviderInstanceEnabled(instance) &&
    typeof instance.config === "object" &&
    instance.config !== null &&
    "setupMode" in instance.config &&
    instance.config.setupMode === "managed"
  );
}

function parseLimitSourceScopeKey(
  scopeTargetKey: string,
  limitSources: ReadonlyArray<UsageLimitSourceSnapshot>,
  settings: ServerSettings,
): { readonly sourceId: string; readonly accountId: string } | null {
  if (!scopeTargetKey.startsWith(LIMIT_SOURCE_SCOPE_PREFIX)) return null;
  const rest = scopeTargetKey.slice(LIMIT_SOURCE_SCOPE_PREFIX.length);
  for (const source of limitSources) {
    const prefix = `${source.id}:`;
    if (rest.startsWith(prefix)) {
      return { sourceId: source.id, accountId: rest.slice(prefix.length) };
    }
  }
  for (const sourceId of Object.keys(settings.usageLimitSources)) {
    const prefix = `${sourceId}:`;
    if (rest.startsWith(prefix)) {
      return { sourceId, accountId: rest.slice(prefix.length) };
    }
  }
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  return { sourceId: rest.slice(0, sep), accountId: rest.slice(sep + 1) };
}

function providerIdentity(provider: ServerProvider | undefined): IdentityFields | null {
  if (provider === undefined) return null;
  const identity = normalizeIdentityFields({
    email: provider.auth.email,
    workspaceId: provider.auth.workspaceId,
    credentialFingerprint: provider.usageLimits?.credentialFingerprint,
  });
  return hasAnyIdentity(identity) ? identity : null;
}

function sourceAccountIdentity(account: UsageLimitSourceAccount): IdentityFields | null {
  const identity = normalizeIdentityFields({
    email: account.email,
    workspaceId: account.workspaceId,
    credentialFingerprint: account.usageLimits.credentialFingerprint,
  });
  return hasAnyIdentity(identity) ? identity : null;
}

function resolveTargetOwner(input: {
  readonly scopeTargetKey: string;
  readonly driver: ProviderDriverKind;
  readonly providersById: ReadonlyMap<ProviderInstanceId, ServerProvider>;
  readonly limitSources: ReadonlyArray<UsageLimitSourceSnapshot>;
  readonly settings: ServerSettings;
  readonly liveIdentityOverride?: IdentityFields | null | undefined;
}): ScopeOwnerContext {
  const { scopeTargetKey, driver, providersById, limitSources, settings, liveIdentityOverride } =
    input;
  const usageProvider = usageProviderForDriver(driver);

  if (scopeTargetKey.startsWith(PROVIDER_SCOPE_PREFIX)) {
    const instanceId = ProviderInstanceId.make(scopeTargetKey.slice(PROVIDER_SCOPE_PREFIX.length));
    const liveProvider = providersById.get(instanceId);
    const liveIdentity = liveIdentityOverride ?? providerIdentity(liveProvider);
    if (usageProvider === null || !isInstanceAllowedAndEnabled(instanceId, settings)) {
      return {
        scopeTargetKey,
        driver,
        usageProvider,
        attributedInstanceIds: [],
        liveIdentity,
        ownerAmbiguous: false,
        tokenRecordsMissing: true,
      };
    }
    return {
      scopeTargetKey,
      driver,
      usageProvider,
      attributedInstanceIds: [instanceId],
      liveIdentity,
      ownerAmbiguous: false,
      tokenRecordsMissing: false,
    };
  }

  const parsedLimit = parseLimitSourceScopeKey(scopeTargetKey, limitSources, settings);
  if (parsedLimit === null || usageProvider === null) {
    return {
      scopeTargetKey,
      driver,
      usageProvider,
      attributedInstanceIds: [],
      liveIdentity: liveIdentityOverride ?? null,
      ownerAmbiguous: false,
      tokenRecordsMissing: true,
    };
  }

  if (parsedLimit.sourceId === CODEX_CLI_SOURCE_ID) {
    if (!hasEnabledAllowedManagedCodex(settings)) {
      return {
        scopeTargetKey,
        driver,
        usageProvider,
        attributedInstanceIds: [],
        liveIdentity: liveIdentityOverride ?? null,
        ownerAmbiguous: false,
        tokenRecordsMissing: true,
      };
    }
    const managedIds = Object.keys(settings.providerInstances)
      .map((id) => ProviderInstanceId.make(id))
      .filter((id) => isManagedCodexInstance(id, settings));
    const matchedLive = managedIds
      .map((id) => providersById.get(id))
      .filter((p): p is ServerProvider => p !== undefined);
    const matchedIdentity = liveIdentityOverride ?? providerIdentity(matchedLive[0]);
    const hasConflictingManaged = matchedLive.some((candidate) => {
      const idFields = providerIdentity(candidate);
      return (
        matchedIdentity !== null &&
        idFields !== null &&
        identitiesConflict(serializeIdentityFields(matchedIdentity), idFields)
      );
    });
    return {
      scopeTargetKey,
      driver,
      usageProvider,
      attributedInstanceIds: managedIds,
      liveIdentity: matchedIdentity,
      ownerAmbiguous: hasConflictingManaged,
      tokenRecordsMissing: managedIds.length === 0,
    };
  }

  const source = limitSources.find((candidate) => candidate.id === parsedLimit.sourceId);
  if (source === undefined || source.kind === "http") {
    return {
      scopeTargetKey,
      driver,
      usageProvider,
      attributedInstanceIds: [],
      liveIdentity: liveIdentityOverride ?? null,
      ownerAmbiguous: false,
      tokenRecordsMissing: true,
    };
  }

  // CLIProxy / hub accounts: only attributable when uniquely wired to allowed instance(s)
  // without pooling multiple same-driver hub accounts onto the same local transcripts.
  const sourceAccount = source.accounts.find((acct) => acct.id === parsedLimit.accountId);
  const accountIdentity =
    liveIdentityOverride ?? (sourceAccount ? sourceAccountIdentity(sourceAccount) : null);
  const sameDriverAccounts = source.accounts.filter((acct) => acct.driver === driver);
  const matchingAllowedIds: ProviderInstanceId[] = [];
  for (const id of Object.keys(settings.providerInstances).map((raw) =>
    ProviderInstanceId.make(raw),
  )) {
    if (!isInstanceAllowedAndEnabled(id, settings)) continue;
    const configured = settings.providerInstances[id];
    if (configured?.driver !== driver) continue;
    const liveProvider = providersById.get(id);
    const viaHubEndpoint =
      source.origin !== undefined && liveProvider?.auth.endpoint === source.origin;
    const sameIdentity = sameVerifiedIdentity(accountIdentity, providerIdentity(liveProvider));
    if (viaHubEndpoint || sameIdentity) {
      matchingAllowedIds.push(id);
    }
  }
  const hasMultiplePooledAccounts = sameDriverAccounts.length > 1;
  return {
    scopeTargetKey,
    driver,
    usageProvider,
    attributedInstanceIds: matchingAllowedIds,
    liveIdentity: accountIdentity,
    ownerAmbiguous: hasMultiplePooledAccounts && matchingAllowedIds.length > 0,
    tokenRecordsMissing: matchingAllowedIds.length === 0,
  };
}

function collectLiveWindowTargets(
  providers: ReadonlyArray<ServerProvider>,
  limitSources: ReadonlyArray<UsageLimitSourceSnapshot>,
  settings: ServerSettings,
  filter: {
    readonly scopeTargetKey?: string | undefined;
    readonly driver?: ProviderDriverKind | undefined;
  },
): ReadonlyArray<LiveWindowTarget> {
  const byKey = new Map<string, LiveWindowTarget>();
  const upsert = (candidate: LiveWindowTarget) => {
    if (filter.scopeTargetKey !== undefined && candidate.scopeTargetKey !== filter.scopeTargetKey) {
      return;
    }
    if (filter.driver !== undefined && candidate.driver !== filter.driver) {
      return;
    }
    const dedupeKey = `${candidate.scopeTargetKey}\0${candidate.window.id}`;
    const existing = byKey.get(dedupeKey);
    if (existing !== undefined && existing.checkedAtMs >= candidate.checkedAtMs) {
      return;
    }
    byKey.set(dedupeKey, candidate);
  };

  for (const provider of providersWithLimits(providers)) {
    const limits = provider.usageLimits;
    if (limits === undefined || limitsNotice(limits) !== null) continue;
    const checkedAtMs = parseIsoMs(limits.checkedAt) ?? 0;
    const scopeTargetKey = providerScopeTargetKey(provider.instanceId);
    const identity = providerIdentity(provider);
    for (const window of limits.windows) {
      upsert({
        sourceKind: "provider",
        scopeTargetKey,
        driver: provider.driver,
        checkedAtMs,
        window,
        identity,
      });
    }
  }

  for (const source of limitSources) {
    const sourceCheckedAtMs = parseIsoMs(source.checkedAt) ?? 0;
    if (source.kind === "codexCli" && !hasEnabledAllowedManagedCodex(settings)) {
      continue;
    }
    if (source.kind !== "codexCli" && !Object.hasOwn(settings.usageLimitSources, source.id)) {
      continue;
    }
    for (const account of source.accounts) {
      if (limitsNotice(account.usageLimits) !== null) continue;
      const checkedAtMs = parseIsoMs(account.usageLimits.checkedAt) ?? sourceCheckedAtMs;
      const scopeTargetKey = `${usageLimitSourceScopeTargetKey(source.id)}:${account.id}`;
      const identity = sourceAccountIdentity(account);
      for (const window of account.usageLimits.windows) {
        upsert({
          sourceKind: "usageLimitSource",
          scopeTargetKey,
          driver: account.driver,
          checkedAtMs,
          window,
          identity,
        });
      }
    }
    for (const quotaAccount of source.quotaAccounts ?? []) {
      const driver =
        source.kind === "codexCli"
          ? ProviderDriverKind.make("codex")
          : quotaAccount.providerInstanceId !== undefined &&
              settings.providerInstances[quotaAccount.providerInstanceId] !== undefined
            ? settings.providerInstances[quotaAccount.providerInstanceId]!.driver
            : ProviderDriverKind.make("codex");
      const sourceKind: UsageQuotaSourceKind =
        quotaAccount.providerInstanceId !== undefined ? "provider" : "usageLimitSource";
      const scopeTargetKey =
        quotaAccount.providerInstanceId !== undefined
          ? providerScopeTargetKey(quotaAccount.providerInstanceId)
          : `${usageLimitSourceScopeTargetKey(source.id)}:${quotaAccount.id}`;
      for (const window of quotaAccount.windows) {
        upsert({
          sourceKind,
          scopeTargetKey,
          driver,
          checkedAtMs: sourceCheckedAtMs,
          window,
          identity: null,
        });
      }
    }
  }

  return [...byKey.values()];
}

function hasSharedDirConflict(input: {
  readonly attributedIds: ReadonlyArray<ProviderInstanceId>;
  readonly dirsByInstanceId: ReadonlyMap<ProviderInstanceId, ReadonlyArray<string>>;
  readonly identityByInstanceId: ReadonlyMap<ProviderInstanceId, IdentityFields | null>;
}): boolean {
  if (input.attributedIds.length === 0) return false;
  const ownedSet = new Set<ProviderInstanceId>(input.attributedIds);
  const ownedDirs = new Set<string>();
  for (const id of input.attributedIds) {
    for (const dir of input.dirsByInstanceId.get(id) ?? []) {
      ownedDirs.add(dir);
    }
  }
  if (ownedDirs.size === 0) return false;

  for (const [otherId, otherDirs] of input.dirsByInstanceId) {
    if (ownedSet.has(otherId)) continue;
    if (!otherDirs.some((dir) => ownedDirs.has(dir))) continue;
    const otherIdentity = input.identityByInstanceId.get(otherId) ?? null;
    for (const ownedId of input.attributedIds) {
      const ownedIdentity = input.identityByInstanceId.get(ownedId) ?? null;
      if (!sameVerifiedIdentity(ownedIdentity, otherIdentity)) {
        return true;
      }
    }
  }
  return false;
}

function hasOverlappingOtherEpoch(input: {
  readonly scopeTargetKey: string;
  readonly targetEpochId: string | null;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly nowMs: number;
  readonly allCycles: ReadonlyArray<UsageQuotaCycle>;
  readonly dirsByInstanceId: ReadonlyMap<ProviderInstanceId, ReadonlyArray<string>>;
  readonly ownerByScopeKey: ReadonlyMap<string, ScopeOwnerContext>;
}): boolean {
  const owner = input.ownerByScopeKey.get(input.scopeTargetKey);
  const ownedDirs = new Set<string>();
  for (const id of owner?.attributedInstanceIds ?? []) {
    for (const dir of input.dirsByInstanceId.get(id) ?? []) {
      ownedDirs.add(dir);
    }
  }

  for (const cycle of input.allCycles) {
    const startMs = parseIsoMs(cycle.startedAt);
    const endMs = parseIsoMs(cycle.closedAt ?? cycle.lastObservedAt) ?? input.nowMs;
    if (startMs === null || endMs <= input.windowStartMs || startMs >= input.windowEndMs) {
      continue;
    }
    if (cycle.scopeTargetKey === input.scopeTargetKey) {
      if (input.targetEpochId !== null && cycle.accountScopeKey !== input.targetEpochId) {
        return true;
      }
      continue;
    }
    if (ownedDirs.size === 0) continue;
    const otherOwner = input.ownerByScopeKey.get(cycle.scopeTargetKey);
    const sharesDir = (otherOwner?.attributedInstanceIds ?? []).some((id) =>
      (input.dirsByInstanceId.get(id) ?? []).some((dir) => ownedDirs.has(dir)),
    );
    if (!sharesDir) continue;
    if (input.targetEpochId === null || cycle.accountScopeKey !== input.targetEpochId) {
      return true;
    }
  }
  return false;
}

function sourcesMissingForWindow(
  attributedIds: ReadonlyArray<ProviderInstanceId>,
  sources: ReadonlyArray<UsageAttributedSource>,
  bounds: Extract<ResolvedQuotaWindowBounds, { readonly ok: true }>,
): boolean {
  if (attributedIds.length === 0) return true;
  const ownedSet = new Set<ProviderInstanceId>(attributedIds);
  const matching = sources.filter((source) => source.instanceIds.some((id) => ownedSet.has(id)));
  if (matching.length === 0) return true;
  for (const source of matching) {
    if (source.status === "failed") return true;
    if (source.refreshing && source.scannedFiles === 0) return true;
    if (source.status === "partial") {
      if (source.scannedFiles === 0 || source.malformedRecords.length === 0) return true;
      if (
        source.malformedRecords.some((ts) => ts >= bounds.windowStartMs && ts < bounds.windowEndMs)
      ) {
        return true;
      }
    }
  }
  return false;
}

export const readUsageQuotaHistoryWithEfficiency = Effect.fn(
  "quotaEfficiencyAttribution.readUsageQuotaHistoryWithEfficiency",
)(function* (
  input: UsageQuotaHistoryInput | undefined,
  deps: QuotaEfficiencyAttributionDeps,
): Effect.fn.Return<UsageQuotaHistory, UsageReadError> {
  const history = yield* deps.usageQuotaHistory.getHistory(input);
  if (input?.includeTokenEfficiency !== true) {
    return history;
  }

  const nowMs = yield* Clock.currentTimeMillis;
  const [providers, limitSources, settings, unfilteredHistory] = yield* Effect.all(
    [
      deps.providerRegistry.getProviders,
      deps.usageLimitSources.current,
      deps.serverSettings.getSettings.pipe(
        Effect.catchCause(
          (cause) =>
            new UsageReadError({
              reason: "scanFailed",
              detail: "Server settings could not be read.",
              cause: Cause.squash(cause),
            }),
        ),
      ),
      input.sinceTime !== undefined || input.untilTime !== undefined
        ? deps.usageQuotaHistory.getHistory({
            scopeTargetKey: input.scopeTargetKey,
            driver: input.driver,
            includeSnapshots: false,
          })
        : Effect.succeed<UsageQuotaHistory | null>(null),
    ],
    { concurrency: "unbounded" },
  );

  const allCycles = unfilteredHistory?.cycles ?? history.cycles;
  const allScopes = unfilteredHistory?.scopes ?? history.scopes;
  const scopeMap = new Map<string, UsageQuotaHistoryScope>(
    allScopes.map((scope) => [scope.scopeTargetKey, scope] as const),
  );
  const providersById = new Map<ProviderInstanceId, ServerProvider>(
    providers.map((provider) => [provider.instanceId, provider] as const),
  );

  const liveTargets = collectLiveWindowTargets(providers, limitSources, settings, {
    scopeTargetKey: input.scopeTargetKey,
    driver: input.driver,
  });

  const ownerByScopeKey = new Map<string, ScopeOwnerContext>();
  const ensureOwner = (
    scopeTargetKey: string,
    driver: ProviderDriverKind,
    liveIdentityOverride?: IdentityFields | null | undefined,
  ): ScopeOwnerContext => {
    const existing = ownerByScopeKey.get(scopeTargetKey);
    if (existing !== undefined) return existing;
    const owner = resolveTargetOwner({
      scopeTargetKey,
      driver,
      providersById,
      limitSources,
      settings,
      liveIdentityOverride,
    });
    ownerByScopeKey.set(scopeTargetKey, owner);
    return owner;
  };

  for (const target of liveTargets) {
    ensureOwner(target.scopeTargetKey, target.driver, target.identity);
  }
  for (const cycle of allCycles) {
    ensureOwner(cycle.scopeTargetKey, cycle.driver);
  }

  const liveBounds = liveTargets.map((target) => ({
    target,
    bounds: resolveQuotaWindowBounds({
      mode: "current",
      resetsAt: target.window.resetsAt ?? null,
      windowDurationMins: target.window.windowDurationMins ?? null,
      nowMs,
    }),
  }));
  const cycleBounds = history.cycles.map((cycle) => ({
    cycle,
    bounds: resolveQuotaWindowBounds({
      mode: "cycle",
      resetsAt: cycle.resetsAt,
      windowDurationMins: cycle.windowDurationMins,
      closedAt: cycle.closedAt,
      completeness: cycle.completeness,
    }),
  }));

  let minWindowStartMs = Infinity;
  let maxWindowEndMs = -Infinity;
  const providersToScan = new Set<UsageProviderKind>();
  let needsAttributionScan = false;

  for (const { target, bounds } of liveBounds) {
    if (!bounds.ok) continue;
    const owner = ownerByScopeKey.get(target.scopeTargetKey)!;
    if (owner.usageProvider === null || owner.tokenRecordsMissing) continue;
    providersToScan.add(owner.usageProvider);
    needsAttributionScan = true;
    if (target.window.usedPercent >= QUOTA_MIN_PERCENT_USED) {
      if (bounds.windowStartMs < minWindowStartMs) minWindowStartMs = bounds.windowStartMs;
      if (bounds.windowEndMs > maxWindowEndMs) maxWindowEndMs = bounds.windowEndMs;
    }
  }
  for (const { cycle, bounds } of cycleBounds) {
    if (!bounds.ok) continue;
    const owner = ownerByScopeKey.get(cycle.scopeTargetKey)!;
    if (owner.usageProvider === null || owner.tokenRecordsMissing) continue;
    providersToScan.add(owner.usageProvider);
    needsAttributionScan = true;
    if (cycle.lastUsedPercent >= QUOTA_MIN_PERCENT_USED) {
      if (bounds.windowStartMs < minWindowStartMs) minWindowStartMs = bounds.windowStartMs;
      if (bounds.windowEndMs > maxWindowEndMs) maxWindowEndMs = bounds.windowEndMs;
    }
  }

  const attribution =
    needsAttributionScan && providersToScan.size > 0
      ? yield* deps.usage.queryTokenAttribution({
          minWindowStartMs: Number.isFinite(minWindowStartMs)
            ? minWindowStartMs
            : Math.max(0, nowMs - 1),
          maxWindowEndMs: Number.isFinite(maxWindowEndMs) ? maxWindowEndMs : nowMs,
          providers: [...providersToScan],
        })
      : {
          records: [] as ReadonlyArray<UsageAttributedRecord>,
          sources: [] as ReadonlyArray<UsageAttributedSource>,
          dirsByInstanceId: new Map<ProviderInstanceId, ReadonlyArray<string>>(),
        };

  const identityByInstanceId = new Map<ProviderInstanceId, IdentityFields | null>();
  for (const [id, provider] of providersById) {
    identityByInstanceId.set(id, providerIdentity(provider));
  }
  for (const instanceId of attribution.dirsByInstanceId.keys()) {
    if (!identityByInstanceId.has(instanceId)) {
      const historyIdentity =
        scopeMap.get(providerScopeTargetKey(instanceId))?.identityFingerprint ?? null;
      identityByInstanceId.set(instanceId, parseIdentityFingerprint(historyIdentity));
    }
  }

  const recordsCache = new Map<string, ReadonlyArray<QuotaTokenRecordInput>>();
  const recordsForOwner = (owner: ScopeOwnerContext): ReadonlyArray<QuotaTokenRecordInput> => {
    if (owner.attributedInstanceIds.length === 0) return [];
    const cacheKey = owner.attributedInstanceIds.join("\0");
    const cached = recordsCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const ownedSet = new Set<ProviderInstanceId>(owner.attributedInstanceIds);
    const filtered: QuotaTokenRecordInput[] = [];
    for (const record of attribution.records) {
      if (!record.instanceIds.some((id) => ownedSet.has(id))) continue;
      filtered.push({
        provider: record.provider,
        timestampMs: record.timestampMs,
        model: record.model,
        ...(record.rateModel === undefined ? {} : { rateModel: record.rateModel }),
        tokens: record.tokens,
        ...(record.tokensUnknown === true ? { tokensUnknown: true } : {}),
      });
    }
    recordsCache.set(cacheKey, filtered);
    return filtered;
  };

  const evaluateWindow = (params: {
    readonly scopeTargetKey: string;
    readonly owner: ScopeOwnerContext;
    readonly boundsInput: Parameters<typeof computeQuotaTokenEfficiency>[0]["bounds"];
    readonly resolvedBounds: ResolvedQuotaWindowBounds;
    readonly windowId: string;
    readonly modelIds?: ReadonlyArray<string> | undefined;
    readonly providerIds?: ReadonlyArray<string> | undefined;
    readonly usedPercent: number;
    readonly epochId: string | null;
    readonly checkLiveIdentity: boolean;
  }): QuotaTokenEfficiency => {
    if (!params.resolvedBounds.ok) {
      return { kind: "unavailable", reason: params.resolvedBounds.reason };
    }
    if (params.owner.usageProvider === null) {
      return { kind: "unavailable", reason: "tokens_missing" };
    }

    const historyScope = scopeMap.get(params.scopeTargetKey);
    const liveIdentityConflict =
      params.checkLiveIdentity &&
      params.owner.liveIdentity !== null &&
      historyScope?.identityFingerprint != null &&
      identitiesConflict(historyScope.identityFingerprint, params.owner.liveIdentity);

    const sharedDirConflict = hasSharedDirConflict({
      attributedIds: params.owner.attributedInstanceIds,
      dirsByInstanceId: attribution.dirsByInstanceId,
      identityByInstanceId,
    });

    const epochConflict = hasOverlappingOtherEpoch({
      scopeTargetKey: params.scopeTargetKey,
      targetEpochId: params.epochId,
      windowStartMs: params.resolvedBounds.windowStartMs,
      windowEndMs: params.resolvedBounds.windowEndMs,
      nowMs,
      allCycles,
      dirsByInstanceId: attribution.dirsByInstanceId,
      ownerByScopeKey,
    });

    const accountMismatch =
      params.owner.ownerAmbiguous || liveIdentityConflict || sharedDirConflict || epochConflict;

    const tokenRecordsMissing =
      params.owner.tokenRecordsMissing ||
      sourcesMissingForWindow(
        params.owner.attributedInstanceIds,
        attribution.sources,
        params.resolvedBounds,
      );

    return computeQuotaTokenEfficiency({
      scope: {
        driver: params.owner.driver,
        provider: params.owner.usageProvider,
        windowId: params.windowId,
        ...(params.modelIds === undefined ? {} : { modelIds: params.modelIds }),
        ...(params.providerIds === undefined ? {} : { providerIds: params.providerIds }),
      },
      bounds: params.boundsInput,
      usedPercent: params.usedPercent,
      accountMismatch,
      tokenRecordsMissing,
      records: recordsForOwner(params.owner),
    });
  };

  const windowEfficiencies: UsageQuotaWindowEfficiency[] = liveBounds.map(({ target, bounds }) => {
    const owner = ownerByScopeKey.get(target.scopeTargetKey)!;
    const historyScope = scopeMap.get(target.scopeTargetKey);
    const modelIds = "modelIds" in target.window ? target.window.modelIds : undefined;
    const providerIds = "providerIds" in target.window ? target.window.providerIds : undefined;
    const tokenEfficiency = evaluateWindow({
      scopeTargetKey: target.scopeTargetKey,
      owner,
      boundsInput: {
        mode: "current",
        resetsAt: target.window.resetsAt ?? null,
        windowDurationMins: target.window.windowDurationMins ?? null,
        nowMs,
      },
      resolvedBounds: bounds,
      windowId: target.window.id,
      modelIds,
      providerIds,
      usedPercent: target.window.usedPercent,
      epochId: historyScope?.epochId ?? null,
      checkLiveIdentity: true,
    });
    return {
      sourceKind: target.sourceKind,
      scopeTargetKey: target.scopeTargetKey,
      accountScopeKey: historyScope?.epochId ?? null,
      driver: target.driver,
      windowId: target.window.id,
      windowKind: target.window.kind,
      windowLabel: target.window.label,
      resetsAt: normalizeIso(target.window.resetsAt),
      windowDurationMins: target.window.windowDurationMins ?? null,
      usedPercent: target.window.usedPercent,
      tokenEfficiency,
    };
  });

  const cycles: UsageQuotaCycle[] = cycleBounds.map(({ cycle, bounds }) => {
    const owner = ownerByScopeKey.get(cycle.scopeTargetKey)!;
    const historyScope = scopeMap.get(cycle.scopeTargetKey);
    const isCurrentEpoch =
      historyScope !== undefined && historyScope.epochId === cycle.accountScopeKey;
    const tokenEfficiency = evaluateWindow({
      scopeTargetKey: cycle.scopeTargetKey,
      owner,
      boundsInput: {
        mode: "cycle",
        resetsAt: cycle.resetsAt,
        windowDurationMins: cycle.windowDurationMins,
        closedAt: cycle.closedAt,
        completeness: cycle.completeness,
      },
      resolvedBounds: bounds,
      windowId: cycle.windowId,
      usedPercent: cycle.lastUsedPercent,
      epochId: cycle.accountScopeKey,
      checkLiveIdentity: isCurrentEpoch,
    });
    return {
      ...cycle,
      tokenEfficiency,
    };
  });

  return {
    ...history,
    cycles,
    windowEfficiencies,
  };
});
