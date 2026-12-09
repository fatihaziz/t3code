import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as UsageQuotaHistoryService from "../usage/UsageQuotaHistoryService.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const PRUNE_INTERVAL = Duration.hours(6);

const make = Effect.gen(function* () {
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;
  const quotaHistory = yield* UsageQuotaHistoryService.UsageQuotaHistoryService;
  const settingsService = yield* ServerSettings.ServerSettingsService;

  const ingestProviders = Effect.fnUntraced(function* (
    providers: Effect.Success<typeof providerRegistry.getProviders>,
  ) {
    for (const provider of providers) {
      yield* quotaHistory.recordProviderSnapshot(provider);
    }
  });

  const ingestLimitSources = Effect.fnUntraced(function* (
    sources: Effect.Success<typeof usageLimitSources.current>,
  ) {
    for (const source of sources) {
      yield* quotaHistory.recordLimitSourceSnapshot(source);
    }
  });

  // Subscribe before reading initial snapshots so updates racing startup are not missed.
  const providerChanges = yield* providerRegistry.streamChanges.pipe(
    Stream.toQueue({ capacity: "unbounded" }),
  );
  const limitSourceChanges = yield* usageLimitSources.streamChanges.pipe(
    Stream.toQueue({ capacity: "unbounded" }),
  );

  yield* quotaHistory.pruneExpired().pipe(Effect.ignore);
  yield* providerRegistry.getProviders.pipe(
    Effect.flatMap((providers) => ingestProviders(providers)),
    Effect.ignore,
  );
  yield* usageLimitSources.current.pipe(
    Effect.flatMap((sources) => ingestLimitSources(sources)),
    Effect.ignore,
  );

  yield* Stream.fromQueue(providerChanges).pipe(
    Stream.runForEach((providers) => ingestProviders(providers)),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  yield* Stream.fromQueue(limitSourceChanges).pipe(
    Stream.runForEach((sources) => ingestLimitSources(sources)),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  let previousRetention: number | "unlimited" | undefined;
  yield* settingsService.subscribeChanges.pipe(
    Effect.flatMap((stream) =>
      stream.pipe(
        Stream.runForEach((settings) => {
          if (
            previousRetention !== undefined &&
            previousRetention === settings.usageHistoryRetentionDays
          ) {
            return Effect.void;
          }
          previousRetention = settings.usageHistoryRetentionDays;
          return quotaHistory.pruneExpired().pipe(Effect.asVoid);
        }),
      ),
    ),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  yield* Stream.tick(PRUNE_INTERVAL).pipe(
    Stream.runForEach(() => quotaHistory.pruneExpired().pipe(Effect.asVoid)),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );
});

export const layer = Layer.effectDiscard(make);
