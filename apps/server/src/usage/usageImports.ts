import { UsageReadError, UsageProviderKind, type UsageReportingKind } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { hashCacheDiscriminator } from "./usageTranscriptReader.ts";
import { totalTokens, type UsageRecord } from "@t3tools/provider-core/server/usage";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

const isNativeProvider = Schema.is(UsageProviderKind);

export type ImportSource = "omp" | "9router";
export interface ImportedUsage {
  source: ImportSource;
  upstream: string;
  record: UsageRecord<UsageReportingKind>;
}

export function canonicalUpstream(provider: string) {
  provider = provider.trim();
  switch (provider) {
    case "openai-codex":
      return "codex";
    case "anthropic":
    case "claudeAgent":
      return "claude";
    case "google-antigravity":
      return "antigravity";
    default:
      return !provider || isNativeProvider(provider) ? provider : hashCacheDiscriminator(provider);
  }
}

// One occurrence from each source may represent the same call. Keep the maximum
// multiplicity, never collapse repeats within one source.
export function makeReconciler() {
  const nativePi = new Set<string>();
  const ranks = new Map<string, Map<string, number>>();
  const candidates = new Map<string, Set<string>>();
  let ambiguous = 0;
  let matched = 0;
  function accept(record: UsageRecord<UsageReportingKind>, source: string, upstream: string) {
    const { timestampMs, model, totals: t } = record;
    const weak = timestampMs + ":" + totalTokens(t);
    const key = JSON.stringify([
      upstream,
      model,
      timestampMs,
      t.uncachedInputTokens,
      t.cachedInputTokens,
      t.cacheCreationTokens,
      t.outputTokens,
      t.reasoningTokens,
    ]);
    let counts = ranks.get(key);
    if (!counts) ranks.set(key, (counts = new Map()));
    const rank = (counts.get(source) ?? 0) + 1;
    const duplicate =
      !!upstream && !!model && totalTokens(t) > 0 && [...counts.values()].some((n) => n >= rank);
    counts.set(source, rank);
    let sources = candidates.get(weak);
    if (!sources) candidates.set(weak, (sources = new Set()));
    if (duplicate) matched++;
    else if ([...sources].some((other) => other !== source) && counts.size === 1) ambiguous++;
    sources.add(source);
    return !duplicate;
  }
  return {
    native(record: UsageRecord) {
      if (record.provider === "pi" && record.dedupeKey) {
        nativePi.add(hashCacheDiscriminator(record.dedupeKey));
        return;
      }
      accept(record, "native", record.provider);
    },
    imports(rows: readonly ImportedUsage[]) {
      const groups = new Map<string, UsageRecord<UsageReportingKind>[]>();
      // Register Pi matches first so a corresponding router call cannot win by row order.
      for (const { source, upstream, record } of rows) {
        if (source === "omp" && record.dedupeKey && nativePi.has(record.dedupeKey)) {
          accept(record, source, upstream);
          matched++;
        }
      }
      for (const { source, upstream, record } of rows) {
        if (source === "omp" && record.dedupeKey && nativePi.has(record.dedupeKey)) continue;
        if (!accept(record, source, upstream)) continue;
        const dir = "import:" + source + ":" + record.provider;
        let records = groups.get(dir);
        if (!records) groups.set(dir, (records = []));
        records.push(record);
      }
      return { groups, matched, ambiguous };
    },
  };
}

export const readUsageImports = Effect.fn("usage.readImports")(function* (
  sql: SqlClient.SqlClient | undefined,
  since: number,
  until: number,
  cutoff: number,
  denied: ReadonlySet<UsageProviderKind>,
) {
  if (!sql) return [];
  return yield* Effect.gen(function* () {
    const first = yield* sql<{
      timestamp_ms: number;
    }>`SELECT timestamp_ms FROM usage_imports ORDER BY timestamp_ms LIMIT 1`;
    if (!first.length || first[0]!.timestamp_ms >= until) return [];
    if (first[0]!.timestamp_ms < cutoff) {
      yield* sql`DELETE FROM usage_imports WHERE timestamp_ms < ${cutoff}`;
    }
    const rows = yield* sql<{ source: ImportSource; upstream: string; record: string }>`
      SELECT source,upstream,record FROM usage_imports
      WHERE timestamp_ms >= ${Math.max(since, cutoff)} AND timestamp_ms < ${until}
      ORDER BY source DESC, source_id`;
    return rows
      .filter((row) => !isNativeProvider(row.upstream) || !denied.has(row.upstream))
      .map((row) => ({
        ...row,
        record: JSON.parse(row.record) as UsageRecord<UsageReportingKind>,
      }));
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.fail(
        new UsageReadError({
          reason: "scanFailed",
          detail: "Imported usage could not be read.",
          cause,
        }),
      ),
    ),
  );
});

export const purgeUsageImports = Effect.fn("usage.purgeImports")(function* (
  sql: SqlClient.SqlClient,
  providers: ReadonlySet<UsageProviderKind>,
) {
  for (const provider of providers) {
    yield* sql`DELETE FROM usage_imports WHERE upstream=${provider} OR source=${provider}`;
  }
  if (providers.size) yield* sql`DELETE FROM usage_import_scan WHERE source IN ('omp','9router')`;
});
