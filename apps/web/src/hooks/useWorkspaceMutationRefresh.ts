import { useEffect, useRef } from "react";

function workspaceMutationRefreshToken(
  resourceKey: string,
  mutationId: string | null,
): string | null {
  return mutationId === null ? null : `${resourceKey}\u0000${mutationId}`;
}

export function useWorkspaceMutationRefresh(input: {
  readonly enabled?: boolean;
  readonly mutationId: string | null;
  readonly refresh: () => void;
  readonly resourceKey: string;
  readonly skipInitial?: () => boolean;
}): void {
  const { enabled = true, mutationId, refresh, resourceKey, skipInitial } = input;
  const handledTokenRef = useRef<string | null>(null);
  const mountedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetches the resource once per new workspace mutation token
  useEffect(() => {
    const isInitial = !mountedRef.current;
    mountedRef.current = true;
    if (!enabled) return;
    const token = workspaceMutationRefreshToken(resourceKey, mutationId);
    if (token === null || token === handledTokenRef.current) return;
    handledTokenRef.current = token;
    if (isInitial && skipInitial?.()) return;
    refresh();
  }, [enabled, mutationId, refresh, resourceKey, skipInitial]);
}
