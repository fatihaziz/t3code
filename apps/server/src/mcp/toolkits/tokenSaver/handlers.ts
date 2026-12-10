import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as TokenSaverService from "../../../tokenSaver/TokenSaverService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TokenSaverToolkit } from "./tools.ts";

function tokenSaverSessionIdOf(scope: McpInvocationContext.McpInvocationScope): string {
  return scope.thread?.threadId ?? scope.client?.sessionId ?? scope.requestNamespace;
}

const make = Effect.gen(function* () {
  const tokenSaverOption = yield* Effect.serviceOption(TokenSaverService.TokenSaverService);

  return {
    headroom_retrieve: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        if (Option.isNone(tokenSaverOption)) {
          return yield* Effect.fail({
            code: "helper_unavailable" as const,
            message: "TokenSaver service is not configured in this environment.",
          });
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const sessionId = tokenSaverSessionIdOf(scope);
        return yield* tokenSaverOption.value
          .retrieveForSession({
            sessionId,
            hash: input.hash,
          })
          .pipe(
            Effect.mapError((error) => ({
              code: error.code,
              message: error.message,
            })),
          );
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof TokenSaverToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(TokenSaverToolkit, make);
