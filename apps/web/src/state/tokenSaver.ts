import {
  WS_METHODS,
  type EnvironmentId,
  type ThreadId,
  type TokenSaverAccountingSummary,
} from "@t3tools/contracts";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

const tokenSaverEnvironment = {
  threadStats: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:token-saver:thread-stats",
    tag: WS_METHODS.tokenSaverGetThreadStats,
  }),
};

export interface ThreadTokenSaverState {
  readonly accounting: TokenSaverAccountingSummary | null;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
}

export function useThreadTokenSaverStats(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): ThreadTokenSaverState {
  const query = useEnvironmentQuery(
    environmentId !== null && threadId !== null
      ? tokenSaverEnvironment.threadStats({
          environmentId,
          input: { threadId },
        })
      : null,
  );
  return {
    accounting: query.data?.accounting ?? null,
    isPending: query.isPending,
    error: query.error,
    refresh: query.refresh,
  };
}
