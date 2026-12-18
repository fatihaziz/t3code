// oxlint-disable effecttsgo/node-builtin-import -- Test file creates temporary directories for isolated SQLite and Headroom state.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  PullRequestOperationError,
  SourceControlProviderKind,
  ThreadId,
  type OrchestrationProjectShell,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";
import { McpSchema, McpServer } from "effect/ai";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import {
  gitManagerTestLayer,
  pullRequestServiceTestLayer,
  v2PullRequestThread,
} from "../../testkit/PullRequestFixtures.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { HeadroomProtocol2Client, resolveHeadroomBinary, sha256Hex } from "./HeadroomProtocol2.ts";
import * as TokenSaverService from "./TokenSaverService.ts";

const PROJECT_ID = ProjectId.make("project-tokensaver");
const THREAD_A = ThreadId.make("thread-tokensaver-a");
const THREAD_B = ThreadId.make("thread-tokensaver-b");

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

/** Generate a realistic, compressible CI log (> 2048 UTF-16 code units). */
function makeCompressibleCiLog(tag: string, lines = 90): string {
  const header = `[CI ${tag}] Running vitest suite on node v26.13.0 (windows-x64)\n`;
  const body = Array.from(
    { length: lines },
    (_, i) =>
      `Step ${String(i + 1).padStart(3, "0")}: Compiling workspace package @t3tools/module-${i % 7} with full diagnostics and verbose trace output for build ${tag} iteration ${i * 13}.`,
  ).join("\n");
  const footer = `\nFAIL apps/server/src/example.test.ts > suite > assertion failed on ${tag}\nExpected: 200\nReceived: 500\n`;
  return `${header}${body}${footer}`;
}

function extractCcrHash(text: string): string | null {
  const match = /<<ccr:([0-9a-f]{24})>>\s*$/.exec(text);
  return match?.[1] ?? null;
}

const resolvedBinaryPromise = resolveHeadroomBinary();

function makeProject(): OrchestrationProjectShell {
  return {
    id: PROJECT_ID,
    title: "TokenSaver Project",
    workspaceRoot: "/workspace/tokensaver",
    defaultModelSelection: null,
    scripts: [],
    repositoryIdentity: {
      canonicalKey: "github.com/t3tools/t3code",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "git@github.com:T3Tools/T3Code.git",
      },
      provider: SourceControlProviderKind.make("github"),
      displayName: "T3Tools/T3Code",
      owner: "T3Tools",
      name: "T3Code",
    },
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
}

function makeLink(): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "t3tools/t3code",
    number: 42,
    url: "https://github.com/t3tools/t3code/pull/42",
    source: "manual",
    linkedAt: "2026-08-01T00:00:00.000Z",
    snapshot: null,
    stack: null,
  };
}

function makeTestThread(id: ThreadId) {
  return v2PullRequestThread({
    id,
    projectId: PROJECT_ID,
    title: "TokenSaver Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [makeLink()],
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestUserMessageAt: "2026-08-20T00:00:00.000Z",
  });
}

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "tokensaver-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "tokensaver-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

function scopeFor(
  threadId: ThreadId,
  requestNamespace = `ns-${threadId}`,
): McpInvocationContext.McpInvocationScope {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace,
    thread: {
      threadId,
      providerSessionId: `provider-${requestNamespace}`,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["pull-requests"]),
    issuedAt: 1,
    forge: true,
  };
}

type CheckLogsImpl = PullRequestService.PullRequestService["Service"]["checkLogs"];

function buildMcpTestLayer(options: {
  readonly dbPath: string;
  readonly stateDir: string;
  readonly binaryPath?: string;
  readonly checkLogsImpl: CheckLogsImpl;
}) {
  const project = makeProject();
  const threadA = makeTestThread(THREAD_A);
  const threadB = makeTestThread(THREAD_B);

  const threadsById = new Map([
    [THREAD_A, threadA],
    [THREAD_B, threadB],
  ]);

  const sqlLayer = NodeSqliteClient.layer({ filename: options.dbPath });
  const tokenSaverLayer = TokenSaverService.layer({
    binaryPath: options.binaryPath,
    stateDir: options.stateDir,
  }).pipe(Layer.provide(sqlLayer));

  const pullRequests = pullRequestServiceTestLayer({
    addressedProject: () => Effect.succeed(project),
    checkLogs: options.checkLogsImpl,
  });
  const dependencies = Layer.mergeAll(
    Layer.effect(
      ThreadManagement.ThreadManagementService,
      Effect.map(ThreadManagement.ThreadManagementService, (real) =>
        ThreadManagement.ThreadManagementService.of({
          ...real,
          getThreadShell: (id) => Effect.succeed(threadsById.get(id) ?? null),
        }),
      ),
    ),
    Layer.effect(
      Orchestrator.OrchestratorV2,
      Effect.map(Orchestrator.OrchestratorV2, (real) =>
        Orchestrator.OrchestratorV2.of({
          ...real,
          getThreadShell: (id) => Effect.succeed(threadsById.get(id) ?? null),
        }),
      ),
    ),
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (real) =>
        ProjectService.ProjectService.of({
          ...real,
          getShell: (id) =>
            Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
          listShells: () => Effect.succeed([project]),
        }),
      ),
    ),
    pullRequests,
    PullRequestReviewGuideService.layer.pipe(
      Layer.provide(PullRequestReviewGuides.layer),
      Layer.provide(pullRequests),
    ),
    Layer.succeed(PullRequestWatchService.PullRequestWatchService, {
      setWatching: () => Effect.die("Unexpected watch request in ci_logs"),
    }),
    gitManagerTestLayer(),
    PullRequestSyncReactor.layer.pipe(
      Layer.provide(gitManagerTestLayer()),
      Layer.provide(pullRequests),
    ),
    WorkspaceFolders.layer,
  );

  return Layer.mergeAll(
    McpHttpServer.layerPullRequestsToolkit,
    McpHttpServer.layerTokenSaverToolkit,
    Layer.succeed(McpSchema.McpServerClient, mcpClient),
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(tokenSaverLayer),
    Layer.provide(dependencies),
    Layer.provide(makeMcpTestBaseLayer({ prefix: "t3-tokensaver-mcp-" })),
  );
}

describe("TokenSaver v1 (Headroom protocol 2 on ci_logs)", () => {
  it.effect(
    "T1: delivers compressed ci_logs with no duplicate original and preserves contract",
    () =>
      Effect.gen(function*() {
        const resolved = yield* Effect.promise(() => resolvedBinaryPromise);
        expect(
          resolved.available,
          `Expected protocol-2 omp-headroom binary: ${resolved.available ? "" : resolved.reason}`,
        ).toBe(true);
        if (!resolved.available) return;

        const stateDir = makeTempDir("t3-tokensaver-t1-state-");
        const dbPath = NodePath.join(makeTempDir("t3-tokensaver-t1-db-"), "t3.sqlite");
        const rawLog = makeCompressibleCiLog("T1-unit-tests", 100);
        const shortLog = "PASS all 3 quick checks\n";

        const checkLogsCalls: unknown[] = [];
        const checkLogsImpl: CheckLogsImpl = (input) => {
          checkLogsCalls.push(input);
          return Effect.succeed([
            {
              name: "unit-tests",
              url: "https://github.com/t3tools/t3code/actions/runs/1/job/1",
              log: rawLog,
              truncated: true,
              detail: null,
            },
            {
              name: "quick-lint",
              url: "https://github.com/t3tools/t3code/actions/runs/1/job/2",
              log: shortLog,
              truncated: false,
              detail: "passed",
            },
            {
              name: "pending-job",
              url: null,
              log: null,
              truncated: false,
              detail: "log not available yet",
            },
          ]);
        };

        const layer = buildMcpTestLayer({
          dbPath,
          stateDir,
          binaryPath: resolved.binaryPath,
          checkLogsImpl,
        });

        yield* Effect.gen(function*() {
          const mcp = yield* McpServer.McpServer;
          const tokenSaver = yield* TokenSaverService.TokenSaverService;

          // Call ci_logs through the real MCP server boundary
          const callResult = yield* mcp
            .callTool({
              name: "ci_logs",
              arguments: { number: 42 },
            })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(THREAD_A)),
            );

          expect(callResult.isError).not.toBe(true);
          const structured = callResult.structuredContent as {
            readonly number: number;
            readonly url: string;
            readonly checks: ReadonlyArray<{
              readonly name: string;
              readonly url: string | null;
              readonly log: string | null;
              readonly truncated: boolean;
              readonly detail: string | null;
            }>;
          };

          // Contract preservation (f7041fabc)
          expect(structured.number).toBe(42);
          expect(structured.url).toBe("https://github.com/t3tools/t3code/pull/42");
          expect(structured.checks).toHaveLength(3);

          const [compressedCheck, shortCheck, nullCheck] = structured.checks;
          expect(compressedCheck?.name).toBe("unit-tests");
          expect(compressedCheck?.url).toBe(
            "https://github.com/t3tools/t3code/actions/runs/1/job/1",
          );
          expect(compressedCheck?.truncated).toBe(true);
          expect(compressedCheck?.detail).toBeNull();
          expect(compressedCheck?.log).not.toBeNull();
          expect(compressedCheck!.log!.length).toBeLessThan(rawLog.length);
          expect(extractCcrHash(compressedCheck!.log!)).not.toBeNull();

          // Short and null checks preserved verbatim (4ce01933e)
          expect(shortCheck?.log).toBe(shortLog);
          expect(shortCheck?.truncated).toBe(false);
          expect(shortCheck?.detail).toBe("passed");
          expect(nullCheck?.url).toBeNull();
          expect(nullCheck?.log).toBeNull();
          expect(nullCheck?.detail).toBe("log not available yet");

          // No duplicate original anywhere in model-facing payload (a6a6e3ce7)
          const serializedResult = JSON.stringify(callResult);
          expect(serializedResult).not.toContain(rawLog);
          for (const block of callResult.content) {
            if (block.type === "text") {
              expect(block.text).not.toContain(rawLog);
              expect(block.text).toContain(extractCcrHash(compressedCheck!.log!)!);
            }
          }

          // Savings are confirmed in Headroom stats
          const stats = yield* tokenSaver.getThreadStats(THREAD_A);
          expect(stats.status).toBe("available");
          expect(stats.confirmedCount).toBe(1);
          expect(stats.grossSavedTokens).toBeGreaterThan(0);
          expect(stats.netSavedTokens).toBe(stats.grossSavedTokens);
          expect(stats.complete).toBe(true);
        }).pipe(Effect.provide(layer));

        // Non-agent callers of PullRequestService.checkLogs still receive the raw original log
        const directChecks = yield* checkLogsImpl({} as never);
        expect(directChecks[0]?.log).toBe(rawLog);
        expect(checkLogsCalls).toHaveLength(2);
      }),
  );

  it.effect(
    "T2: originating session recovers byte-for-byte after reconnect, second session denied, charged once + lossy bypass",
    () =>
      Effect.gen(function*() {
        const resolved = yield* Effect.promise(() => resolvedBinaryPromise);
        if (!resolved.available) return;

        const stateDir = makeTempDir("t3-tokensaver-t2-state-");
        const dbPath = NodePath.join(makeTempDir("t3-tokensaver-t2-db-"), "t3.sqlite");
        // Include UTF-8 + surrogate-pair emoji (521056e3a / d75aa2aa2)
        const rawLog = `${makeCompressibleCiLog("T2-unicode-🚀-日本語", 95)}\nEmoji check: 🧪✅🔥\n`;

        const checkLogsImpl: CheckLogsImpl = () =>
          Effect.succeed([
            {
              name: "e2e-suite",
              url: "https://github.com/t3tools/t3code/actions/runs/2/job/1",
              log: rawLog,
              truncated: false,
              detail: null,
            },
          ]);

        // Phase 1: Session A compresses via ci_logs
        const layerBeforeReconnect = buildMcpTestLayer({
          dbPath,
          stateDir,
          binaryPath: resolved.binaryPath,
          checkLogsImpl,
        });

        let hash = "";
        let savedBeforeRetrieve = 0;

        yield* Effect.gen(function*() {
          const mcp = yield* McpServer.McpServer;
          const tokenSaver = yield* TokenSaverService.TokenSaverService;
          const callResult = yield* mcp
            .callTool({ name: "ci_logs", arguments: { number: 42 } })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(THREAD_A, "conn-1"),
              ),
            );
          const structured = callResult.structuredContent as {
            readonly checks: ReadonlyArray<{ readonly log: string | null }>;
          };
          hash = extractCcrHash(structured.checks[0]!.log!) ?? "";
          expect(hash).toMatch(/^[0-9a-f]{24}$/);

          const stats = yield* tokenSaver.getThreadStats(THREAD_A);
          savedBeforeRetrieve = stats.grossSavedTokens;
          expect(savedBeforeRetrieve).toBeGreaterThan(0);
        }).pipe(Effect.provide(layerBeforeReconnect));

        // Phase 2: Reconnect (fresh server/service layer on same SQLite + Headroom stateDir, new connection namespace)
        const layerAfterReconnect = buildMcpTestLayer({
          dbPath,
          stateDir,
          binaryPath: resolved.binaryPath,
          checkLogsImpl,
        });

        yield* Effect.gen(function*() {
          const mcp = yield* McpServer.McpServer;
          const tokenSaver = yield* TokenSaverService.TokenSaverService;

          // Second session MUST NOT retrieve Session A's hash
          const deniedResult = yield* mcp
            .callTool({ name: "headroom_retrieve", arguments: { hash } })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(THREAD_B, "conn-other"),
              ),
            );
          expect(deniedResult.isError).toBe(true);
          const deniedText = deniedResult.content
            .map((c) => (c.type === "text" ? c.text : ""))
            .join("");
          expect(deniedText).toContain("access_denied");
          expect(deniedText).not.toContain(rawLog);

          // Originating session recovers byte-for-byte after reconnect
          const recovered = yield* mcp
            .callTool({ name: "headroom_retrieve", arguments: { hash } })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(THREAD_A, "conn-2"),
              ),
            );
          expect(recovered.isError).not.toBe(true);
          const recoveredBody = recovered.structuredContent as {
            readonly hash: string;
            readonly text: string;
            readonly returnedTokens: number;
          };
          expect(recoveredBody.hash).toBe(hash);
          expect(recoveredBody.text).toBe(rawLog);
          expect(Buffer.from(recoveredBody.text, "utf8").equals(Buffer.from(rawLog, "utf8"))).toBe(
            true,
          );
          expect(recoveredBody.returnedTokens).toBeGreaterThan(0);

          const statsAfterFirst = yield* tokenSaver.getThreadStats(THREAD_A);
          expect(statsAfterFirst.retrievalSuccessCount).toBe(1);
          expect(statsAfterFirst.retrievedTokens).toBe(recoveredBody.returnedTokens);
          expect(statsAfterFirst.netSavedTokens).toBe(
            savedBeforeRetrieve - recoveredBody.returnedTokens,
          );
          expect(statsAfterFirst.lossyBypassActive).toBe(true);
          expect(statsAfterFirst.complete).toBe(true);

          // Second retrieval of the same hash by originating session is charged ONCE (idempotent)
          const replayedRetrieve = yield* mcp
            .callTool({ name: "headroom_retrieve", arguments: { hash } })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(THREAD_A, "conn-3"),
              ),
            );
          expect(replayedRetrieve.isError).not.toBe(true);
          const statsAfterReplay = yield* tokenSaver.getThreadStats(THREAD_A);
          expect(statsAfterReplay.retrievalSuccessCount).toBe(1);
          expect(statsAfterReplay.retrievedTokens).toBe(recoveredBody.returnedTokens);
          expect(statsAfterReplay.complete).toBe(true);

          // Headroom's lossy-compression bypass policy now prevents lossy compression on next ci_logs call
          const nextLogResult = yield* mcp
            .callTool({ name: "ci_logs", arguments: { number: 42 } })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(THREAD_A, "conn-3"),
              ),
            );
          const nextStructured = nextLogResult.structuredContent as {
            readonly checks: ReadonlyArray<{ readonly log: string | null }>;
          };
          expect(nextStructured.checks[0]?.log).toBe(rawLog);
        }).pipe(Effect.provide(layerAfterReconnect));
      }),
  );

  it.effect(
    "T3: replay adds zero credit, digest mismatch earns zero, unavailable helper falls back & distinguishes measured zero",
    () =>
      Effect.gen(function*() {
        const resolved = yield* Effect.promise(() => resolvedBinaryPromise);
        if (!resolved.available) return;

        const stateDir = makeTempDir("t3-tokensaver-t3-state-");
        const dbPath = NodePath.join(makeTempDir("t3-tokensaver-t3-db-"), "t3.sqlite");
        const sqlLayer = NodeSqliteClient.layer({ filename: dbPath });

        // 1. Measured zero vs unavailable
        const availableLayer = TokenSaverService.layer({
          binaryPath: resolved.binaryPath,
          stateDir,
        }).pipe(Layer.provide(sqlLayer));

        yield* Effect.gen(function*() {
          const tokenSaver = yield* TokenSaverService.TokenSaverService;

          // Fresh session with available helper -> measured zero
          const zeroStats = yield* tokenSaver.getThreadStats("thread-fresh-zero");
          expect(zeroStats.status).toBe("available");
          expect(zeroStats.unavailableReason).toBeNull();
          expect(zeroStats.netSavedTokens).toBe(0);
          expect(zeroStats.confirmedCount).toBe(0);
          expect(zeroStats.complete).toBe(true);

          // Replay delivery -> adds zero extra credit
          const log1 = makeCompressibleCiLog("T3-replay", 95);
          const delivered = yield* tokenSaver.compressCiLogs({
            sessionId: "thread-replay",
            callId: "call-1",
            checks: [{ name: "build", url: null, log: log1, truncated: false, detail: null }],
          });
          expect(delivered.confirmed).toBe(true);
          expect(delivered.candidates).toHaveLength(1);
          const statsOnce = yield* tokenSaver.getThreadStats("thread-replay");
          expect(statsOnce.confirmedCount).toBe(1);
          expect(statsOnce.grossSavedTokens).toBeGreaterThan(0);

          // Replay exact confirmDelivery
          yield* tokenSaver.confirmDelivery({
            sessionId: "thread-replay",
            occurrenceId: delivered.occurrenceId,
            ts: delivered.ts,
            textParts: [
              {
                index: 0,
                replacementDigest: sha256Hex(delivered.checks[0]!.log!),
              },
            ],
          });
          const statsAfterReplay = yield* tokenSaver.getThreadStats("thread-replay");
          expect(statsAfterReplay.confirmedCount).toBe(1);
          expect(statsAfterReplay.grossSavedTokens).toBe(statsOnce.grossSavedTokens);
          expect(statsAfterReplay.netSavedTokens).toBe(statsOnce.netSavedTokens);
          expect(statsAfterReplay.complete).toBe(true);

          // Digest mismatch -> rejected, earns zero
          const log2 = makeCompressibleCiLog("T3-mismatch", 95);
          const unconfirmed = yield* tokenSaver.compressCiLogs({
            sessionId: "thread-mismatch",
            callId: "call-2",
            checks: [{ name: "build", url: null, log: log2, truncated: false, detail: null }],
            autoConfirm: false,
          });
          expect(unconfirmed.candidates).toHaveLength(1);
          yield* tokenSaver.confirmDelivery({
            sessionId: "thread-mismatch",
            occurrenceId: unconfirmed.occurrenceId,
            ts: unconfirmed.ts,
            textParts: [{ index: 0, replacementDigest: "0".repeat(64) }],
          });
          const mismatchStats = yield* tokenSaver.getThreadStats("thread-mismatch");
          expect(mismatchStats.status).toBe("available");
          expect(mismatchStats.confirmedCount).toBe(0);
          expect(mismatchStats.grossSavedTokens).toBe(0);
          expect(mismatchStats.netSavedTokens).toBe(0);
          expect(mismatchStats.rejectedCount).toBe(1);
          expect(mismatchStats.pendingCount).toBe(0);
        }).pipe(Effect.provide(availableLayer));

        // 2. Unavailable helper (missing binary) -> returns original log & reports unavailable
        const rawLog = makeCompressibleCiLog("T3-unavailable", 95);
        const unavailableMcpLayer = buildMcpTestLayer({
          dbPath,
          stateDir,
          binaryPath: NodePath.join(stateDir, "does-not-exist-omp-headroom.exe"),
          checkLogsImpl: () =>
            Effect.succeed([
              { name: "build", url: null, log: rawLog, truncated: false, detail: null },
            ]),
        });

        yield* Effect.gen(function*() {
          const mcp = yield* McpServer.McpServer;
          const tokenSaver = yield* TokenSaverService.TokenSaverService;

          const callResult = yield* mcp
            .callTool({ name: "ci_logs", arguments: { number: 42 } })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(THREAD_A)),
            );
          expect(callResult.isError).not.toBe(true);
          const structured = callResult.structuredContent as {
            readonly checks: ReadonlyArray<{ readonly log: string | null }>;
          };
          expect(structured.checks[0]?.log).toBe(rawLog);

          const unavailableStats = yield* tokenSaver.getThreadStats(THREAD_A);
          expect(unavailableStats.status).toBe("unavailable");
          expect(unavailableStats.unavailableReason).not.toBeNull();
          expect(unavailableStats.netSavedTokens).toBeNull();
          expect(unavailableStats.complete).toBe(false);
        }).pipe(Effect.provide(unavailableMcpLayer));
      }),
  );

  it.effect(
    "Regression properties: preserves upstream checkLogs errors (46b51ce6d/af284ac21) and invalid_hash handling (b3f84fd0a)",
    () =>
      Effect.gen(function*() {
        const resolved = yield* Effect.promise(() => resolvedBinaryPromise);
        if (!resolved.available) return;

        const stateDir = makeTempDir("t3-tokensaver-reg-state-");
        const dbPath = NodePath.join(makeTempDir("t3-tokensaver-reg-db-"), "t3.sqlite");
        const layer = buildMcpTestLayer({
          dbPath,
          stateDir,
          binaryPath: resolved.binaryPath,
          checkLogsImpl: () =>
            Effect.fail(
              new PullRequestOperationError({
                operation: "getCheckLogs",
                detail: "upstream forge rate limit exceeded",
              }),
            ),
        });

        yield* Effect.gen(function*() {
          const mcp = yield* McpServer.McpServer;

          const errResult = yield* mcp
            .callTool({ name: "ci_logs", arguments: { number: 42 } })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(THREAD_A)),
            );
          expect(errResult.isError).toBe(true);
          const errText = errResult.content.map((c) => (c.type === "text" ? c.text : "")).join("");
          expect(errText).toContain("upstream forge rate limit exceeded");

          // Invalid hash format rejected before any helper call
          const badHash = yield* mcp
            .callTool({ name: "headroom_retrieve", arguments: { hash: "NOT_A_VALID_HASH" } })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(THREAD_A)),
            );
          expect(badHash.isError).toBe(true);
          const badHashText = badHash.content
            .map((c) => (c.type === "text" ? c.text : ""))
            .join("");
          expect(badHashText).toContain("invalid_hash");
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("publishes only owned parts and withholds retrieval until the debit succeeds", () =>
    Effect.gen(function*() {
      const service = yield* TokenSaverService.TokenSaverService;
      const sql = yield* SqlClient.SqlClient;
      const check = (name: string) => ({
        name,
        url: null,
        log: makeCompressibleCiLog(name),
        truncated: false,
        detail: null,
      });
      const checks = [check("first"), check("second")];
      yield* sql`CREATE TRIGGER reject_owner BEFORE INSERT ON token_saver_hash_owners
        WHEN NEW.session_id = 'reject' OR EXISTS (SELECT 1 FROM token_saver_hash_owners)
        BEGIN SELECT RAISE(ABORT, 'injected ownership failure'); END`;
      const rejected = yield* service.compressCiLogs({
        sessionId: "reject",
        callId: "reject",
        checks: checks.slice(0, 1),
      });
      expect(rejected.helperAvailable).toBe(true);
      expect(rejected.checks).toEqual(checks.slice(0, 1));
      expect(rejected.candidates).toEqual([]);
      expect(rejected.confirmed).toBe(false);
      expect((yield* service.getThreadStats("reject")).confirmedCount).toBe(0);
      const sessionId = "mixed";
      const mixed = yield* service.compressCiLogs({ sessionId, callId: "mixed", checks });
      expect(mixed.checks[1]).toEqual(checks[1]);
      expect(mixed.candidates.map((c) => c.part)).toEqual([0]);
      expect(mixed.confirmed).toBe(true);
      const candidate = mixed.candidates[0]!;
      const hash = candidate.hash!;
      const debit = vi.spyOn(HeadroomProtocol2Client.prototype, "recordRetrieved");
      try {
        debit.mockRejectedValueOnce(new Error("injected debit failure"));
        const failure = yield* Effect.flip(service.retrieveForSession({ sessionId, hash }));
        expect(failure.code).toBe("helper_unavailable");
        const before = yield* service.getThreadStats(sessionId);
        expect(before.confirmedCount).toBe(1);
        expect(before.retrievedTokens).toBe(0);
        for (let replay = 0; replay < 2; replay++) {
          expect((yield* service.retrieveForSession({ sessionId, hash })).text).toBe(
            checks[0]!.log,
          );
          expect(yield* service.getThreadStats(sessionId)).toMatchObject({
            status: "available",
            retrievedTokens: candidate.originalTokens,
            netSavedTokens: -candidate.compressedTokens,
            retrievalSuccessCount: 1,
          });
        }
      } finally {
        debit.mockRestore();
      }
    }).pipe(
      Effect.provide(
        TokenSaverService.layer({
          stateDir: makeTempDir("t3-tokensaver-failure-"),
        }).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
      ),
    ),
  );

  it.effect(
    "Invariant model check (bounded event orderings): at-most-once savings credit & session-scoped retrieval isolation",
    () =>
      Effect.gen(function*() {
        const resolved = yield* Effect.promise(() => resolvedBinaryPromise);
        if (!resolved.available) return;

        // Bounded model: 2 sessions (S1/S2), 16 two-step orderings over confirm/retrieve.
        // Checks I1 (at-most-once credit), I2 (at-most-once retrieval charge), I3 (S2 always denied).
        type EventKind = "confirm_match" | "confirm_mismatch" | "retrieve_s1" | "retrieve_s2";
        const alphabet: ReadonlyArray<EventKind> = [
          "confirm_match",
          "confirm_mismatch",
          "retrieve_s1",
          "retrieve_s2",
        ];

        const traces: Array<[EventKind, EventKind]> = [];
        for (const a of alphabet) {
          for (const b of alphabet) {
            traces.push([a, b]);
          }
        }

        const stateDir = makeTempDir("t3-tokensaver-inv-state-");
        const dbPath = NodePath.join(makeTempDir("t3-tokensaver-inv-db-"), "t3.sqlite");
        const sqlLayer = NodeSqliteClient.layer({ filename: dbPath });
        const serviceLayer = TokenSaverService.layer({
          binaryPath: resolved.binaryPath,
          stateDir,
        }).pipe(Layer.provide(sqlLayer));

        yield* Effect.gen(function*() {
          const tokenSaver = yield* TokenSaverService.TokenSaverService;

          for (let traceIdx = 0; traceIdx < traces.length; traceIdx += 1) {
            const trace = traces[traceIdx]!;
            const s1 = `inv-s1-${traceIdx}`;
            const s2 = `inv-s2-${traceIdx}`;
            const log = makeCompressibleCiLog(`INV-${traceIdx}`, 90);

            const compressed = yield* tokenSaver.compressCiLogs({
              sessionId: s1,
              callId: `call-${traceIdx}`,
              checks: [{ name: "ci", url: null, log, truncated: false, detail: null }],
              autoConfirm: false,
            });
            expect(compressed.candidates).toHaveLength(1);
            const candidate = compressed.candidates[0]!;
            const expectedDelta = candidate.originalTokens - candidate.compressedTokens;
            const hash = candidate.hash!;
            expect(hash).toMatch(/^[0-9a-f]{24}$/);

            let firstConfirmWasMatch: boolean | null = null;

            for (const event of trace) {
              if (event === "confirm_match") {
                if (firstConfirmWasMatch === null) firstConfirmWasMatch = true;
                yield* tokenSaver.confirmDelivery({
                  sessionId: s1,
                  occurrenceId: compressed.occurrenceId,
                  ts: compressed.ts,
                  textParts: [{ index: 0, replacementDigest: candidate.replacementDigest }],
                });
              } else if (event === "confirm_mismatch") {
                if (firstConfirmWasMatch === null) firstConfirmWasMatch = false;
                yield* tokenSaver.confirmDelivery({
                  sessionId: s1,
                  occurrenceId: compressed.occurrenceId,
                  ts: compressed.ts,
                  textParts: [{ index: 0, replacementDigest: "f".repeat(64) }],
                });
              } else if (event === "retrieve_s1") {
                const res = yield* tokenSaver.retrieveForSession({ sessionId: s1, hash });
                expect(res.text).toBe(log);
              } else if (event === "retrieve_s2") {
                const denied = yield* Effect.flip(
                  tokenSaver.retrieveForSession({ sessionId: s2, hash }),
                );
                // Invariant I3: foreign session ALWAYS denied
                expect(denied.code).toBe("access_denied");
              }
            }

            const stats = yield* tokenSaver.getThreadStats(s1);
            // Invariant I1: at-most-once credit; mismatch first earns 0
            expect(stats.confirmedCount).toBeLessThanOrEqual(1);
            if (firstConfirmWasMatch === true) {
              expect(stats.confirmedCount).toBe(1);
              expect(stats.grossSavedTokens).toBe(expectedDelta);
            } else {
              expect(stats.confirmedCount).toBe(0);
              expect(stats.grossSavedTokens).toBe(0);
            }
            const debit = trace.includes("retrieve_s1") ? candidate.originalTokens : 0;
            expect(stats.retrievalSuccessCount).toBe(Number(trace.includes("retrieve_s1")));
            expect(stats.retrievedTokens).toBe(debit);
            expect(stats.netSavedTokens).toBe((firstConfirmWasMatch ? expectedDelta : 0) - debit);
            expect(yield* tokenSaver.getThreadStats(s2)).toMatchObject({
              status: "available",
              netSavedTokens: 0,
              retrievedTokens: 0,
              confirmedCount: 0,
            });
          }
        }).pipe(Effect.provide(serviceLayer));
      }),
  );
});
