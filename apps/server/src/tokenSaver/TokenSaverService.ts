import {
  type ThreadId,
  type TokenSaverAccountingSummary,
  unavailableTokenSaverAccounting,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  type HeadroomBinaryConfig,
  type HeadroomConfirmPart,
  HeadroomProtocol2Client,
  type HeadroomStatsResponse,
  deterministicUuidV5,
  isValidCcrHash,
  newOccurrenceUuid,
  normalizeHeadroomSessionId,
  sha256Hex,
} from "./HeadroomProtocol2.ts";

/**
 * Minimum UTF-16 code-unit length for `omp-headroom` compression eligibility.
 * Matches `headroom.rs`'s minimum tool_policy gate (`CHECK(gate IN (2048, 8192))`), where
 * inputs shorter than 2048 code units return `unchanged` without recording an attempt.
 */
const HEADROOM_MIN_COMPRESS_CHARS = 2048;

const COMPRESS_CONCURRENCY = 4;

export function hasEligibleCiLogs(checks: ReadonlyArray<CiLogCheckEntry>): boolean {
  for (let i = 0; i < checks.length; i += 1) {
    const log = checks[i]?.log;
    if (log !== null && log !== undefined && log.length >= HEADROOM_MIN_COMPRESS_CHARS) {
      return true;
    }
  }
  return false;
}

export class TokenSaverHelperError extends Schema.TaggedError<TokenSaverHelperError>()(
  "TokenSaverHelperError",
  {
    message: Schema.String,
  },
) {}

export interface CiLogCheckEntry {
  readonly name: string;
  readonly url: string | null;
  readonly log: string | null;
  readonly truncated: boolean;
  readonly detail: string | null;
}

export interface CompressedCandidateInfo {
  readonly part: number;
  readonly replacementDigest: string;
  readonly originalTokens: number;
  readonly compressedTokens: number;
  readonly hash: string | null;
  readonly lossy: boolean;
}

export interface CompressCiLogsResult<T extends CiLogCheckEntry> {
  readonly checks: ReadonlyArray<T>;
  readonly occurrenceId: string;
  readonly ts: number;
  readonly candidates: ReadonlyArray<CompressedCandidateInfo>;
  readonly confirmed: boolean;
  readonly helperAvailable: boolean;
}

export class TokenSaverRetrieveError extends Schema.TaggedError<TokenSaverRetrieveError>()(
  "TokenSaverRetrieveError",
  {
    code: Schema.Literals(["invalid_hash", "access_denied", "not_found", "helper_unavailable"]),
    message: Schema.String,
  },
) {}

export interface TokenSaverRetrieveResult {
  readonly hash: string;
  readonly text: string;
  readonly returnedTokens: number;
}

export interface TokenSaverServiceShape {
  /** Compress eligible `checks[].log` strings and confirm against final delivered digests. */
  readonly compressCiLogs: <T extends CiLogCheckEntry>(input: {
    readonly sessionId: string;
    readonly callId: string;
    readonly checks: ReadonlyArray<T>;
    readonly occurrenceId?: string | undefined;
    readonly ts?: number | undefined;
    /** When false, returns candidates without confirming (used for digest-mismatch/replay tests). */
    readonly autoConfirm?: boolean | undefined;
  }) => Effect.Effect<CompressCiLogsResult<T>>;

  /** Confirm a delivered occurrence against its final textPart replacement digests. */
  readonly confirmDelivery: (input: {
    readonly sessionId: string;
    readonly occurrenceId: string;
    readonly ts: number;
    readonly textParts: ReadonlyArray<HeadroomConfirmPart>;
    readonly ignoreForeign?: boolean | undefined;
  }) => Effect.Effect<void, TokenSaverHelperError>;

  /** Verify session ownership of `hash` BEFORE calling `omp-headroom retrieve <hash>`. */
  readonly retrieveForSession: (input: {
    readonly sessionId: string;
    readonly hash: string;
  }) => Effect.Effect<TokenSaverRetrieveResult, TokenSaverRetrieveError>;

  /** Read accounting state for a thread/session, distinguishing measured zero from `unavailable`. */
  readonly getThreadStats: (
    threadId: ThreadId | string,
  ) => Effect.Effect<TokenSaverAccountingSummary>;
}

export class TokenSaverService extends Context.Service<TokenSaverService, TokenSaverServiceShape>()(
  "t3/tokenSaver/TokenSaverService",
) {}

function mapHeadroomStats(stats: HeadroomStatsResponse): TokenSaverAccountingSummary {
  const grossSavedTokens = Math.max(0, stats.confirmed.session.saved);
  const retrievedTokens = Math.max(0, stats.retrievals.session.returnedTokens);
  const netSavedTokens = grossSavedTokens - retrievedTokens;
  const ciLogsPolicy = stats.policy.tools.find((t) => t.name === "ci_logs");

  return {
    status: "available",
    unavailableReason: null,
    confirmedCount: Math.max(0, stats.confirmed.session.count),
    grossSavedTokens,
    retrievedTokens,
    netSavedTokens,
    originalTokens: Math.max(0, stats.confirmed.session.original),
    compressedTokens: Math.max(0, stats.confirmed.session.compressed),
    pendingCount: Math.max(0, stats.pending.session),
    rejectedCount: Math.max(0, stats.outcomes.session.rejected),
    failedCount: Math.max(0, stats.outcomes.session.failed),
    unchangedCount: Math.max(0, stats.outcomes.session.unchanged),
    retrievalSuccessCount: Math.max(0, stats.retrievals.session.success),
    retrievalFailureCount: Math.max(0, stats.retrievals.session.failure),
    complete: stats.complete,
    lossyBypassActive: stats.policy.sessionWideLossyBypass || ciLogsPolicy?.lossyBypass === true,
  };
}

function estimateFallbackTokens(text: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / 4));
}

const makeTokenSaverService = Effect.fn("TokenSaverService.make")(function* (
  config: HeadroomBinaryConfig = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const client = new HeadroomProtocol2Client(config);

  // Ensure table exists even in isolated/in-memory test DBs that skip full migrations.
  yield* sql`CREATE TABLE IF NOT EXISTS token_saver_hash_owners (
      session_id TEXT NOT NULL,
      hash TEXT NOT NULL CHECK(length(hash) = 24 AND hash NOT GLOB '*[^0-9a-f]*'),
      occurrence_id TEXT NOT NULL,
      original_tokens INTEGER NOT NULL CHECK(original_tokens >= 0),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (session_id, hash)
    ) STRICT`.pipe(Effect.orDie);

  const recordHashOwner = (
    normalizedSessionId: string,
    hash: string,
    occurrenceId: string,
    originalTokens: number,
    createdAt: number,
  ) =>
    sql`INSERT INTO token_saver_hash_owners (
        session_id, hash, occurrence_id, original_tokens, created_at
      ) VALUES (
        ${normalizedSessionId},
        ${hash},
        ${occurrenceId},
        ${Math.max(0, originalTokens)},
        ${createdAt}
      ) ON CONFLICT(session_id, hash) DO NOTHING`.pipe(Effect.asVoid);

  const findHashOwner = (normalizedSessionId: string, hash: string) =>
    sql<{
      readonly session_id: string;
      readonly hash: string;
      readonly occurrence_id: string;
      readonly original_tokens: number;
    }>`SELECT session_id, hash, occurrence_id, original_tokens
        FROM token_saver_hash_owners
        WHERE session_id = ${normalizedSessionId}
          AND hash = ${hash}
        LIMIT 1`.pipe(Effect.map((rows) => rows[0]));

  const compressCiLogs: TokenSaverServiceShape["compressCiLogs"] = Effect.fn(
    "TokenSaverService.compressCiLogs",
  )(function* (input) {
    const occurrenceId = (input.occurrenceId ?? newOccurrenceUuid()).toLowerCase();
    const ts = input.ts ?? (yield* Clock.currentTimeMillis);
    const autoConfirm = input.autoConfirm ?? true;

    const resolution = yield* Effect.promise(() => client.resolve());
    if (!resolution.available) {
      return {
        checks: input.checks,
        occurrenceId,
        ts,
        candidates: [],
        confirmed: false,
        helperAvailable: false,
      };
    }

    const eligibleIndices: Array<number> = [];
    for (let index = 0; index < input.checks.length; index += 1) {
      const log = input.checks[index]?.log;
      if (log !== null && log !== undefined && log.length >= HEADROOM_MIN_COMPRESS_CHARS) {
        eligibleIndices.push(index);
      }
    }

    if (eligibleIndices.length === 0) {
      return {
        checks: input.checks,
        occurrenceId,
        ts,
        candidates: [],
        confirmed: false,
        helperAvailable: true,
      };
    }

    const normalizedSessionId = normalizeHeadroomSessionId(input.sessionId);

    const compressedEntries = yield* Effect.forEach(
      eligibleIndices,
      (index) => {
        const check = input.checks[index]!;
        return Effect.tryPromise({
          try: () =>
            client.compress({
              sessionId: normalizedSessionId,
              occurrenceId,
              tool: "ci_logs",
              callId: input.callId,
              part: index,
              text: check.log!,
            }),
          catch: (error) =>
            new TokenSaverHelperError({
              message: error instanceof Error ? error.message : String(error),
            }),
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("TokenSaver compress failed; falling back to original log", {
              error: error.message,
              checkName: check.name,
            }).pipe(Effect.as(null)),
          ),
          Effect.map((compressed) => ({ index, check, compressed })),
        );
      },
      { concurrency: COMPRESS_CONCURRENCY },
    );

    let deliveredChecks: Array<(typeof input.checks)[number]> | null = null;
    const candidates: CompressedCandidateInfo[] = [];
    const candidateTexts: string[] = [];

    for (let i = 0; i < compressedEntries.length; i += 1) {
      const { index, check, compressed } = compressedEntries[i]!;
      if (compressed === null || compressed.status !== "candidate") {
        continue;
      }

      if (compressed.hash !== null) {
        if (!isValidCcrHash(compressed.hash)) continue;
        const owned = yield* recordHashOwner(
          normalizedSessionId,
          compressed.hash,
          occurrenceId,
          compressed.originalTokens,
          ts,
        ).pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logWarning("Failed to persist TokenSaver hash ownership", {
              error: String(error),
            }).pipe(Effect.as(false)),
          ),
        );
        if (!owned) continue;
      } else if (compressed.lossy) {
        continue;
      }

      if (deliveredChecks === null) {
        deliveredChecks = [...input.checks];
      }
      deliveredChecks[index] = {
        ...check,
        log: compressed.text,
      };
      const digest = sha256Hex(compressed.text);
      candidates.push({
        part: index,
        replacementDigest: digest,
        originalTokens: compressed.originalTokens,
        compressedTokens: compressed.compressedTokens,
        hash: compressed.hash,
        lossy: compressed.lossy,
      });
      candidateTexts.push(compressed.text);
    }

    if (deliveredChecks === null) {
      return {
        checks: input.checks,
        occurrenceId,
        ts,
        candidates,
        confirmed: false,
        helperAvailable: true,
      };
    }

    let confirmed = false;
    if (autoConfirm && candidates.length > 0) {
      // Compute digests from the FINAL delivered checks array at the response boundary;
      // reuse the precomputed SHA-256 when the delivered string is reference-identical.
      const textParts: HeadroomConfirmPart[] = [];
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        const finalLog = deliveredChecks[candidate.part]?.log;
        if (typeof finalLog !== "string") continue;
        textParts.push({
          index: candidate.part,
          replacementDigest:
            finalLog === candidateTexts[i] ? candidate.replacementDigest : sha256Hex(finalLog),
        });
      }

      const confirmResult = yield* Effect.tryPromise({
        try: () =>
          client.confirm({
            sessionId: normalizedSessionId,
            results: [{ occurrenceId, ts, textParts }],
            ignoreForeign: false,
          }),
        catch: (error) =>
          new TokenSaverHelperError({
            message: error instanceof Error ? error.message : String(error),
          }),
      }).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("TokenSaver confirm failed", { error: error.message }).pipe(
            Effect.as(false),
          ),
        ),
      );
      confirmed = confirmResult;
    }

    return {
      checks: deliveredChecks,
      occurrenceId,
      ts,
      candidates,
      confirmed,
      helperAvailable: true,
    };
  });

  const confirmDelivery: TokenSaverServiceShape["confirmDelivery"] = Effect.fn(
    "TokenSaverService.confirmDelivery",
  )(function* (input) {
    yield* Effect.tryPromise({
      try: () =>
        client.confirm({
          sessionId: input.sessionId,
          results: [
            {
              occurrenceId: input.occurrenceId,
              ts: input.ts,
              textParts: input.textParts,
            },
          ],
          ignoreForeign: input.ignoreForeign ?? false,
        }),
      catch: (error) =>
        new TokenSaverHelperError({
          message: error instanceof Error ? error.message : String(error),
        }),
    });
  });

  const retrieveForSession: TokenSaverServiceShape["retrieveForSession"] = Effect.fn(
    "TokenSaverService.retrieveForSession",
  )(function* (input) {
    const hash = input.hash.trim();
    if (!isValidCcrHash(hash)) {
      return yield* new TokenSaverRetrieveError({
        code: "invalid_hash",
        message: "CCR hash must be exactly 24 lowercase hexadecimal characters.",
      });
    }

    const normalizedSession = normalizeHeadroomSessionId(input.sessionId);

    // CRITICAL: Verify session ownership BEFORE calling `omp-headroom retrieve <hash>`.
    const ownerRow = yield* findHashOwner(normalizedSession, hash).pipe(
      Effect.mapError(
        (error) =>
          new TokenSaverRetrieveError({
            code: "helper_unavailable",
            message: `Failed to verify hash ownership: ${String(error)}`,
          }),
      ),
    );
    if (ownerRow === undefined) {
      return yield* new TokenSaverRetrieveError({
        code: "access_denied",
        message:
          "This CCR hash does not belong to the current session and cannot be retrieved here.",
      });
    }

    const resolution = yield* Effect.promise(() => client.resolve());
    if (!resolution.available) {
      return yield* new TokenSaverRetrieveError({
        code: "helper_unavailable",
        message: resolution.reason,
      });
    }

    const retrieved = yield* Effect.tryPromise({
      try: () => client.retrieve(hash),
      catch: (error) =>
        new TokenSaverRetrieveError({
          code: "helper_unavailable",
          message: error instanceof Error ? error.message : String(error),
        }),
    });

    if (!retrieved.found) {
      yield* Effect.tryPromise({
        try: () =>
          client.recordRetrieved({
            sessionId: input.sessionId,
            occurrenceId: newOccurrenceUuid(),
            callId: `retrieve-miss:${hash}`,
            hash,
            success: false,
            returnedTokens: 0,
          }),
        catch: () => undefined,
      }).pipe(Effect.ignore);

      return yield* new TokenSaverRetrieveError({
        code: "not_found",
        message: `Original content for hash ${hash} is no longer available in the CCR store.`,
      });
    }

    // Deterministic occurrence + callId + returnedTokens ensures retrieval is charged ONCE
    // per (session, hash) even on reconnect/replay, while triggering Headroom's lossy bypass.
    const retrievalOccurrenceId = deterministicUuidV5(`${normalizedSession}:${hash}`);
    const returnedTokens =
      ownerRow.original_tokens > 0
        ? ownerRow.original_tokens
        : estimateFallbackTokens(retrieved.text);

    yield* Effect.tryPromise({
      try: () =>
        client.recordRetrieved({
          sessionId: input.sessionId,
          occurrenceId: retrievalOccurrenceId,
          callId: `retrieve:${hash}`,
          hash,
          success: true,
          returnedTokens,
        }),
      catch: (error) =>
        new TokenSaverRetrieveError({
          code: "helper_unavailable",
          message: `Failed to record retrieval: ${String(error)}`,
        }),
    });

    return {
      hash,
      text: retrieved.text,
      returnedTokens,
    };
  });

  const getThreadStats: TokenSaverServiceShape["getThreadStats"] = Effect.fn(
    "TokenSaverService.getThreadStats",
  )(function* (threadId) {
    const resolution = yield* Effect.promise(() => client.resolve());
    if (!resolution.available) {
      return unavailableTokenSaverAccounting(resolution.reason);
    }

    return yield* Effect.tryPromise({
      try: () => client.stats(threadId),
      catch: (error) =>
        new TokenSaverHelperError({
          message: error instanceof Error ? error.message : String(error),
        }),
    }).pipe(
      Effect.map(mapHeadroomStats),
      Effect.catch((error) => Effect.succeed(unavailableTokenSaverAccounting(error.message))),
    );
  });

  return {
    compressCiLogs,
    confirmDelivery,
    retrieveForSession,
    getThreadStats,
  } satisfies TokenSaverServiceShape;
});

export const layer = (config: HeadroomBinaryConfig = {}) =>
  Layer.effect(TokenSaverService, makeTokenSaverService(config));
