import { mcpServerVariableRecord } from "@t3tools/contracts/agentTools";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ndjson from "effect/encoding/Ndjson";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSettingsService from "../serverSettings.ts";

export const GEMINI_DECISION_MCP_SERVER = "gemini-decision";

const MCP_PROTOCOL_VERSION = "2024-11-05";
const MAX_RESPONSE_LINE_BYTES = 1_048_576;
const INITIALIZE_ID = 1;
const DECIDE_CALL_ID = 2;

export const GeminiDecisionErrorReason = Schema.Literals([
  "not-configured",
  "disabled",
  "unsupported-transport",
  "settings-unavailable",
  "spawn-failed",
  "timeout",
  "protocol-error",
  "tool-error",
  "invalid-response",
]);
export type GeminiDecisionErrorReason = typeof GeminiDecisionErrorReason.Type;

export class GeminiDecisionError extends Schema.TaggedError<GeminiDecisionError>()(
  "GeminiDecisionError",
  {
    reason: GeminiDecisionErrorReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not-configured":
        return `The ${GEMINI_DECISION_MCP_SERVER} MCP server is not configured.`;
      case "disabled":
        return `The ${GEMINI_DECISION_MCP_SERVER} MCP server is disabled in T3 settings.`;
      case "unsupported-transport":
        return `The ${GEMINI_DECISION_MCP_SERVER} MCP server must use the stdio transport.`;
      case "settings-unavailable":
        return `Unable to read T3 settings while resolving the ${GEMINI_DECISION_MCP_SERVER} MCP server.`;
      case "spawn-failed":
        return `Failed to start the configured ${GEMINI_DECISION_MCP_SERVER} stdio MCP server.`;
      case "timeout":
        return `The ${GEMINI_DECISION_MCP_SERVER} MCP server timed out.`;
      case "protocol-error":
        return `The ${GEMINI_DECISION_MCP_SERVER} MCP server closed or returned an invalid JSON-RPC message.`;
      case "tool-error":
        return `The ${GEMINI_DECISION_MCP_SERVER} MCP server returned an error from the decide tool.`;
      case "invalid-response":
        return `The ${GEMINI_DECISION_MCP_SERVER} MCP server returned an invalid or incomplete decision response.`;
    }
  }
}

export const isGeminiDecisionError = Schema.is(GeminiDecisionError);

const McpToolCallResult = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optionalKey(Schema.String),
    }),
  ),
  isError: Schema.optionalKey(Schema.Boolean),
});

const decodeToolCallResult = Schema.decodeUnknownEffect(McpToolCallResult);

const writeFrame = (
  handle: ChildProcessSpawner.ChildProcessHandle,
  frame: unknown,
): Effect.Effect<void, GeminiDecisionError> =>
  Stream.make(frame).pipe(
    Stream.pipeThroughChannel(Ndjson.encode()),
    Stream.run(handle.stdin),
    Effect.mapError((cause) => new GeminiDecisionError({ reason: "protocol-error", cause })),
  );

const failPending = (
  pending: ReadonlyArray<Deferred.Deferred<unknown, GeminiDecisionError>>,
  error: GeminiDecisionError,
) => Effect.forEach(pending, (deferred) => Deferred.fail(deferred, error), { discard: true });

export interface GeminiDecisionCallParams {
  /** Must already be validated against the caller's anonymous allowlist fence. */
  readonly input: unknown;
  readonly questions: Readonly<Record<string, unknown>>;
  readonly timeout: Duration.Duration;
  readonly clientName?: string;
}

/**
 * Invokes the configured `gemini-decision` stdio MCP server's `decide` tool
 * with a hard timeout and returns the raw JSON text from its first text block.
 * Callers are strictly responsible for anonymizing `input` before calling this.
 */
export const callGeminiDecisionText = Effect.fn("GeminiDecisionClient.callText")(function* (
  params: GeminiDecisionCallParams,
): Effect.fn.Return<
  string,
  GeminiDecisionError,
  ServerSettingsService.ServerSettingsService | ChildProcessSpawner.ChildProcessSpawner
> {
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const settings = yield* serverSettings.getSettings.pipe(
    Effect.mapError((cause) => new GeminiDecisionError({ reason: "settings-unavailable", cause })),
  );
  const configured = Object.hasOwn(settings.mcpServers, GEMINI_DECISION_MCP_SERVER)
    ? settings.mcpServers[GEMINI_DECISION_MCP_SERVER]
    : undefined;
  if (configured === undefined) {
    return yield* new GeminiDecisionError({ reason: "not-configured" });
  }
  if (!configured.enabled) {
    return yield* new GeminiDecisionError({ reason: "disabled" });
  }
  if (configured.transport.type !== "stdio") {
    return yield* new GeminiDecisionError({ reason: "unsupported-transport" });
  }
  const { command, args, env } = configured.transport;

  const rawResult = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* Effect.acquireRelease(
        spawner
          .spawn(
            ChildProcess.make(command, args, {
              env: mcpServerVariableRecord(env),
              extendEnv: true,
              shell: false,
              stdin: { stream: "pipe", endOnDone: false },
              stdout: "pipe",
              stderr: "ignore",
              killSignal: "SIGTERM",
              forceKillAfter: Duration.seconds(2),
            }),
          )
          .pipe(
            Effect.mapError((cause) => new GeminiDecisionError({ reason: "spawn-failed", cause })),
          ),
        (child) => child.kill().pipe(Effect.ignore),
      );

      const initDeferred = yield* Deferred.make<unknown, GeminiDecisionError>();
      const callDeferred = yield* Deferred.make<unknown, GeminiDecisionError>();
      const pending = [initDeferred, callDeferred] as const;

      const handleLine = (value: unknown): Effect.Effect<void, GeminiDecisionError> => {
        if (!Predicate.isObject(value) || Array.isArray(value)) {
          return failPending(pending, new GeminiDecisionError({ reason: "protocol-error" }));
        }
        const envelope = value as Record<string, unknown>;
        if (!Object.hasOwn(envelope, "id") || envelope.id === undefined || envelope.id === null) {
          return Effect.void;
        }
        const target =
          envelope.id === INITIALIZE_ID
            ? initDeferred
            : envelope.id === DECIDE_CALL_ID
              ? callDeferred
              : undefined;
        if (target === undefined) {
          return failPending(pending, new GeminiDecisionError({ reason: "protocol-error" }));
        }
        if (envelope.error !== undefined) {
          return Deferred.fail(target, new GeminiDecisionError({ reason: "protocol-error" })).pipe(
            Effect.asVoid,
          );
        }
        if (!Object.hasOwn(envelope, "result") || envelope.result === undefined) {
          return Deferred.fail(target, new GeminiDecisionError({ reason: "protocol-error" })).pipe(
            Effect.asVoid,
          );
        }
        return Deferred.succeed(target, envelope.result).pipe(Effect.asVoid);
      };

      yield* handle.stdout.pipe(
        Stream.pipeThroughChannel(
          Ndjson.decode({ ignoreEmptyLines: true, maxLineBytes: MAX_RESPONSE_LINE_BYTES }),
        ),
        Stream.runForEach(handleLine),
        Effect.andThen(failPending(pending, new GeminiDecisionError({ reason: "protocol-error" }))),
        Effect.catch((cause) =>
          failPending(pending, new GeminiDecisionError({ reason: "protocol-error", cause })),
        ),
        Effect.forkScoped,
      );

      yield* writeFrame(handle, {
        jsonrpc: "2.0",
        id: INITIALIZE_ID,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: params.clientName ?? "t3-gemini-decision", version: "1.0.0" },
        },
      });
      const initResult = yield* Deferred.await(initDeferred);
      if (!Predicate.isObject(initResult) || Array.isArray(initResult)) {
        return yield* new GeminiDecisionError({ reason: "protocol-error" });
      }

      yield* writeFrame(handle, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      yield* writeFrame(handle, {
        jsonrpc: "2.0",
        id: DECIDE_CALL_ID,
        method: "tools/call",
        params: {
          name: "decide",
          arguments: {
            input: params.input,
            questions: params.questions,
          },
        },
      });
      return yield* Deferred.await(callDeferred);
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: params.timeout,
      orElse: () => Effect.fail(new GeminiDecisionError({ reason: "timeout" })),
    }),
  );

  const toolResult = yield* decodeToolCallResult(rawResult).pipe(
    Effect.mapError((cause) => new GeminiDecisionError({ reason: "invalid-response", cause })),
  );
  if (toolResult.isError === true) {
    return yield* new GeminiDecisionError({ reason: "tool-error" });
  }
  const text = toolResult.content.find(
    (entry) => entry.type === "text" && typeof entry.text === "string",
  )?.text;
  if (text === undefined) {
    return yield* new GeminiDecisionError({ reason: "invalid-response" });
  }
  return text;
});
