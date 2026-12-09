import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const TokenSaverAvailability = Schema.Literals(["available", "unavailable"]);
export type TokenSaverAvailability = typeof TokenSaverAvailability.Type;

export const TokenSaverAccountingSummary = Schema.Struct({
  /** Whether the Headroom protocol-2 helper is available and responding. */
  status: TokenSaverAvailability,
  /** Reason when `status === "unavailable"`, null when available. */
  unavailableReason: Schema.NullOr(Schema.String),
  /** Confirmed compression count for this thread/session. */
  confirmedCount: NonNegativeInt,
  /** Gross estimated tokens saved across confirmed compressions. */
  grossSavedTokens: NonNegativeInt,
  /** Estimated tokens returned by `headroom_retrieve` calls for this thread/session. */
  retrievedTokens: NonNegativeInt,
  /**
   * Net estimated tokens saved (`grossSavedTokens - retrievedTokens`).
   * `0` means measured zero with an available helper; `null` means helper unavailable.
   */
  netSavedTokens: Schema.NullOr(Schema.Int),
  /** Original estimated tokens before compression (confirmed). */
  originalTokens: NonNegativeInt,
  /** Compressed estimated tokens after compression (confirmed). */
  compressedTokens: NonNegativeInt,
  /** Pending (unconfirmed) compression attempts. */
  pendingCount: NonNegativeInt,
  /** Rejected (digest mismatch / late) compression attempts. */
  rejectedCount: NonNegativeInt,
  /** Failed compression attempts. */
  failedCount: NonNegativeInt,
  /** Unchanged (not compressible / below gate) attempts. */
  unchangedCount: NonNegativeInt,
  /** Successful retrieval count. */
  retrievalSuccessCount: NonNegativeInt,
  /** Failed retrieval count. */
  retrievalFailureCount: NonNegativeInt,
  /** True when the Headroom journal reports complete accounting (no telemetry issues and no pending attempts). */
  complete: Schema.Boolean,
  /** Whether lossy compression is currently bypassed for `ci_logs` or session-wide. */
  lossyBypassActive: Schema.Boolean,
});
export type TokenSaverAccountingSummary = typeof TokenSaverAccountingSummary.Type;

export const TokenSaverThreadStatsInput = Schema.Struct({
  threadId: ThreadId,
});
export type TokenSaverThreadStatsInput = typeof TokenSaverThreadStatsInput.Type;

export const TokenSaverThreadStatsResult = Schema.Struct({
  threadId: ThreadId,
  accounting: TokenSaverAccountingSummary,
});
export type TokenSaverThreadStatsResult = typeof TokenSaverThreadStatsResult.Type;

export function unavailableTokenSaverAccounting(reason: string): TokenSaverAccountingSummary {
  return {
    status: "unavailable",
    unavailableReason: reason,
    confirmedCount: 0,
    grossSavedTokens: 0,
    retrievedTokens: 0,
    netSavedTokens: null,
    originalTokens: 0,
    compressedTokens: 0,
    pendingCount: 0,
    rejectedCount: 0,
    failedCount: 0,
    unchangedCount: 0,
    retrievalSuccessCount: 0,
    retrievalFailureCount: 0,
    complete: false,
    lossyBypassActive: false,
  };
}

export function zeroTokenSaverAccounting(): TokenSaverAccountingSummary {
  return {
    status: "available",
    unavailableReason: null,
    confirmedCount: 0,
    grossSavedTokens: 0,
    retrievedTokens: 0,
    netSavedTokens: 0,
    originalTokens: 0,
    compressedTokens: 0,
    pendingCount: 0,
    rejectedCount: 0,
    failedCount: 0,
    unchangedCount: 0,
    retrievalSuccessCount: 0,
    retrievalFailureCount: 0,
    complete: true,
    lossyBypassActive: false,
  };
}
