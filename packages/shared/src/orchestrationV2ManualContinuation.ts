import {
  isDeliveredProviderTurn,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";

export const MANUAL_RETRY_PROMPT =
  "Retry the interrupted task from the last verified step. Use the conversation history to recover the original request, then finish and verify all remaining authorized work now. " +
  "The failure was not a request to pause. Do not stop at a recap or a plan. Respect my latest instructions, scope and approvals. " +
  "Check what completed and what is still running before acting. Do not repeat completed, running or uncertain state-changing actions. " +
  "If one step is blocked, continue independent work. Report verified results and any concrete blocker that still prevents completion.";

export function supportsManualFailureRetry(
  failure: OrchestrationV2ProviderFailure | null,
): boolean {
  return (
    failure !== null &&
    failure.code !== ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE &&
    (failure.class === "usage_limit" ||
      failure.class === "provider_error" ||
      failure.class === "transport_error" ||
      failure.class === "unknown")
  );
}

export function unsentManualContinuationSource(
  run: Pick<OrchestrationV2Run, "manualContinuationOfRunId"> | undefined,
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
) {
  let sourceId = run?.manualContinuationOfRunId;
  if (sourceId === undefined) return undefined;
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  const acceptedAttempts = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const latestAttempt = (
    runId: OrchestrationV2Run["id"],
    matches: (attempt: (typeof projection.attempts)[number]) => boolean,
  ) =>
    Math.max(
      0,
      ...projection.attempts
        .filter((attempt) => attempt.runId === runId && matches(attempt))
        .map((attempt) => attempt.attemptOrdinal),
    );
  const visited = new Set<OrchestrationV2Run["id"]>();
  while (sourceId !== undefined && !visited.has(sourceId)) {
    visited.add(sourceId);
    const source = runs.get(sourceId);
    if (source === undefined) return undefined;
    const accepted = latestAttempt(sourceId, (attempt) => acceptedAttempts.has(attempt.id));
    // An accepted attempt delivered everything before it; only a later steering restart's message is unsent.
    const restarted = latestAttempt(sourceId, (attempt) => attempt.reason === "steering_restart");
    if (restarted > accepted) return source;
    if (accepted > 0) return undefined;
    if (source.manualContinuationOfRunId === undefined) return source;
    sourceId = source.manualContinuationOfRunId;
  }
  return undefined;
}
