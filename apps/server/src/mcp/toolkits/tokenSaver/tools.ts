import { NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const TokenSaverToolError = Schema.Struct({
  code: Schema.Literals(["invalid_hash", "access_denied", "not_found", "helper_unavailable"]),
  message: Schema.String,
});
export type TokenSaverToolError = typeof TokenSaverToolError.Type;

export const HeadroomRetrieveResult = Schema.Struct({
  hash: Schema.String,
  text: Schema.String,
  returnedTokens: NonNegativeInt,
});
export type HeadroomRetrieveResult = typeof HeadroomRetrieveResult.Type;

const HeadroomRetrieveTool = Tool.make("headroom_retrieve", {
  description:
    "Recover the original uncompressed text for a <<ccr:HASH>> marker created in this session.",
  parameters: Schema.Struct({
    hash: TrimmedNonEmptyString.annotate({
      description: "24-character lowercase hex CCR hash from a <<ccr:HASH>> marker.",
    }),
  }),
  success: HeadroomRetrieveResult,
  failure: TokenSaverToolError,
  dependencies: [McpInvocationContext.McpInvocationContext],
})
  .annotate(Tool.Title, "Retrieve compressed tool output")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const TokenSaverToolkit = Toolkit.make(HeadroomRetrieveTool);
