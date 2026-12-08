import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  clientRpcRequiredScopes,
  type EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";

export function useCanManageGuestShare(environmentId: EnvironmentId): boolean {
  const canGrant = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return canGrant && canOperate && canRead;
}

const managementScopes = clientRpcRequiredScopes(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  type: "thread.guest-share.approve",
});

export function canManageGuestShare(environmentId: EnvironmentId): boolean {
  return managementScopes.every((scope) => readEnvironmentScope(environmentId, scope));
}

/**
 * Whether this environment offers "Share with guest": the user may create links there, and its
 * Guest links beta is on (Settings > Labs). The server refuses links while the beta is off.
 */
export const canShareWithGuestAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const serverConfig = get(environmentPresentations.serverConfigsAtom).get(environmentId);
    return (
      get(serverEnvironment.createGuestShare.permissionAtom(environmentId)) &&
      serverConfig?.settings.guestSharingEnabled === true &&
      (serverConfig.independentGuestOrigin !== undefined ||
        managedCapabilityDenial(serverConfig.managedPolicy, "connect") === undefined)
    );
  }).pipe(Atom.withLabel(`guest-share:available:${environmentId}`)),
);
