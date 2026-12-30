import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { assert, describe, it } from "@effect/vitest";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import type { AutoRouterTelemetry } from "@t3tools/shared/autoModelRouter";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSettingsService from "../serverSettings.ts";
import {
  AUTO_ROUTER_JUDGE_TIMEOUT,
  AutoModelRouterCircuitBreaker,
  AutoModelRouterService,
} from "./AutoModelRouterService.ts";
import { GEMINI_DECISION_MCP_SERVER } from "./GeminiDecisionClient.ts";

const makeTelemetry = (
  overrides?: Partial<{
    taskClass: AutoRouterTelemetry["thread"]["taskClass"];
    burnState: AutoRouterTelemetry["quota"]["burnState"];
    surplusPctWeekly: number;
    contextTokensEst: number;
    lastTier: AutoRouterTelemetry["history"]["lastTier"];
    dwellTurns: number;
    effortCeiling: AutoRouterTelemetry["policy"]["effortCeiling"];
    autoAllowed: boolean;
  }>,
): AutoRouterTelemetry => ({
  schemaVersion: 1,
  clock: {
    nowMs: 1_700_000_000_000,
    resetDeltaSec: { session: 3600, weekly: 86400 },
  },
  quota: {
    sessionRemainingPct: 50,
    weeklyRemainingPct: 50,
    sessionFloorPct: 10,
    weeklyFloorPct: 10,
    surplusPctSession: 0,
    surplusPctWeekly: overrides?.surplusPctWeekly ?? 0,
    deficitPctSession: 0,
    deficitPctWeekly: 0,
    safeTodayPct: 12,
    burnVelocityPctPerHr5m: 2,
    burnVelocityPctPerHr1h: 2,
    burnState: overrides?.burnState ?? "OK",
    constrainingPool: "weekly",
  },
  thread: {
    contextTokensEst: overrides?.contextTokensEst ?? 5_000,
    promptLengthTokensEst: 150,
    complexityBucket: 5,
    taskClass: overrides?.taskClass ?? "ambiguous",
    signals: {
      hasEdit: true,
      isQuestion: false,
      isFollowUp: false,
      debug: false,
      multiFileHint: false,
    },
  },
  policy: {
    autoAllowed: overrides?.autoAllowed ?? true,
    effortCeiling: overrides?.effortCeiling ?? "high",
    allowedCandidates: [
      { alias: "c0", tier: "cheap", costRank: 1, qualityPrior: 0.5, warn: false },
      { alias: "c1", tier: "mid", costRank: 2, qualityPrior: 0.75, warn: false },
      { alias: "c2", tier: "frontier", costRank: 3, qualityPrior: 0.95, warn: false },
    ],
    blockedCount: 0,
  },
  history: {
    lastTier: overrides?.lastTier ?? null,
    lastEffort: "medium",
    dwellTurns: overrides?.dwellTurns ?? 0,
  },
});

const settingsWithServer = (
  entry: ServerSettings["mcpServers"][McpServerName] | undefined,
): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers:
    entry === undefined
      ? {}
      : {
          [McpServerName.make(GEMINI_DECISION_MCP_SERVER)]: entry,
        },
});

const settingsLayer = (settings: ServerSettings) =>
  ServerSettingsService.ServerSettingsService.layerTest(settings).pipe(Layer.orDie);

const fixtureScript = (payload: {
  candidate: string;
  confidence?: number;
  effort?: string;
  expectNoText?: boolean;
}) => `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const req = JSON.parse(trimmed);
  if (req.method === "notifications/initialized") return;
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "gemini-decision", version: "0.1.0" },
      },
    });
    return;
  }
  if (req.method === "tools/call") {
    const input = req.params.arguments.input;
    const raw = JSON.stringify(input);
    if (raw.includes("SECRET_PROMPT") || raw.includes("D:/")) {
      send({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: "leaked" }], isError: true } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [{
          type: "text",
          text: JSON.stringify({
            model: "gemini-decision-2",
            answers: {
              candidate: { type: "choice", choice: ${JSON.stringify(payload.candidate)}, confidence: ${JSON.stringify(payload.confidence ?? 0.92)} },
              effort: { type: "choice", choice: ${JSON.stringify(payload.effort ?? "high")}, confidence: 0.9 },
            },
          }),
        }],
      },
    });
  }
});
`;

const nodeSettings = (payload: Parameters<typeof fixtureScript>[0]) =>
  settingsWithServer({
    enabled: true,
    transport: {
      type: "stdio",
      command: process.execPath,
      args: ["-e", fixtureScript(payload)],
      env: [],
    },
  });

const liveNodeEnv = (settings: ServerSettings) =>
  Layer.mergeAll(
    settingsLayer(settings),
    NodeChildProcessSpawner.layer.pipe(
      Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
    ),
  );

describe("AutoModelRouterService", () => {
  it.effect("uses deterministic fast path without invoking judge on trivial/routine turns", () =>
    Effect.gen(function* () {
      let spawned = false;
      const noSpawn = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.sync(() => {
            spawned = true;
          }).pipe(Effect.andThen(Effect.die("judge must not be spawned"))),
        ),
      );
      const router = new AutoModelRouterService();
      const result = yield* router
        .route({ telemetry: makeTelemetry({ taskClass: "trivial" }) })
        .pipe(
          Effect.provide(Layer.mergeAll(settingsLayer(settingsWithServer(undefined)), noSpawn)),
        );
      assert.strictEqual(result.source, "deterministic");
      assert.isFalse(result.judgeInvoked);
      assert.strictEqual(result.decision?.candidateAlias, "c0");
      assert.strictEqual(result.decision?.reasonCode, "TRIVIAL_FASTPATH");
      assert.isFalse(spawned);
    }),
  );

  it.effect(
    "rejects non-anonymous telemetry containing prompt text, paths, or secrets before spawning",
    () =>
      Effect.gen(function* () {
        let spawned = false;
        const noSpawn = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.sync(() => {
              spawned = true;
            }).pipe(Effect.andThen(Effect.die("judge must not be spawned"))),
          ),
        );
        const router = new AutoModelRouterService();
        const leaked = {
          ...makeTelemetry(),
          promptText: "SECRET_PROMPT D:/repo/secret.ts",
        };
        const result = yield* router
          .route({ telemetry: leaked })
          .pipe(
            Effect.provide(Layer.mergeAll(settingsLayer(settingsWithServer(undefined)), noSpawn)),
          );
        assert.isNull(result.decision);
        assert.strictEqual(result.source, "policy_closed");
        assert.isDefined(result.privacyRejected);
        assert.isFalse(result.judgeInvoked);
        assert.isFalse(spawned);
      }),
  );

  it.live("invokes bounded judge on ambiguous turn and clamps effort to ceiling", () =>
    Effect.gen(function* () {
      const router = new AutoModelRouterService();
      const result = yield* router.route({
        telemetry: makeTelemetry({ effortCeiling: "medium" }),
        // Cold-spawning node.exe on Windows takes ~600ms; the dedicated TestClock test below verifies the 375ms default.
        judgeTimeout: Duration.seconds(5),
      });
      assert.strictEqual(result.source, "judge");
      assert.isTrue(result.judgeInvoked);
      assert.strictEqual(result.decision?.candidateAlias, "c2");
      assert.strictEqual(result.decision?.effort, "medium");
      assert.strictEqual(result.decision?.reasonCode, "AMBIGUOUS_JUDGE");
    }).pipe(
      Effect.provide(
        liveNodeEnv(nodeSettings({ candidate: "c2", confidence: 0.93, effort: "max" })),
      ),
    ),
  );

  it.live(
    "preserves warm cache candidate when burn is not CRITICAL even if judge picks another tier",
    () =>
      Effect.gen(function* () {
        const router = new AutoModelRouterService();
        const result = yield* router.route({
          telemetry: makeTelemetry({
            contextTokensEst: 40_000,
            lastTier: "mid",
            dwellTurns: 1,
            burnState: "OK",
          }),
          judgeTimeout: Duration.seconds(5),
        });
        assert.strictEqual(result.source, "judge");
        assert.strictEqual(result.decision?.candidateAlias, "c1");
        assert.strictEqual(result.decision?.reasonCode, "WARM_CACHE_PRESERVED");
        assert.isTrue(result.decision?.cachePreserved);
      }).pipe(Effect.provide(liveNodeEnv(nodeSettings({ candidate: "c2", confidence: 0.95 })))),
  );

  it.live("falls back deterministically on low confidence or disallowed alias", () =>
    Effect.gen(function* () {
      const router = new AutoModelRouterService();
      const lowConf = yield* router
        .route({
          telemetry: makeTelemetry(),
          judgeTimeout: Duration.seconds(5),
          // Cold-spawning node.exe on Windows (~600ms) exceeds 1% of the 60s default turn estimate.
          turnDurationEstimateMs: 120_000,
        })
        .pipe(Effect.provide(liveNodeEnv(nodeSettings({ candidate: "c2", confidence: 0.5 }))));
      assert.strictEqual(lowConf.source, "fallback");
      assert.strictEqual(lowConf.decision?.reasonCode, "LOW_CONFIDENCE_FALLBACK");

      const invalidAlias = yield* router
        .route({
          telemetry: makeTelemetry(),
          judgeTimeout: Duration.seconds(5),
          turnDurationEstimateMs: 120_000,
        })
        .pipe(Effect.provide(liveNodeEnv(nodeSettings({ candidate: "c99", confidence: 0.99 }))));
      assert.strictEqual(invalidAlias.source, "fallback");
      assert.strictEqual(invalidAlias.decision?.reasonCode, "JUDGE_ERROR_FALLBACK");
    }),
  );

  it.effect("falls back deterministically and kills child on 375ms timeout", () =>
    Effect.gen(function* () {
      let killed = false;
      const hangingSpawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(42),
            stdin: Sink.drain,
            stdout: Stream.never,
            stderr: Stream.empty,
            all: Stream.empty,
            isRunning: Effect.succeed(true),
            exitCode: Effect.never,
            exitStatus: Effect.never,
            kill: () =>
              Effect.sync(() => {
                killed = true;
              }),
            unref: Effect.succeed(Effect.void),
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const router = new AutoModelRouterService();
      const fiber = yield* router.route({ telemetry: makeTelemetry() }).pipe(
        Effect.provide(
          Layer.mergeAll(
            settingsLayer(
              settingsWithServer({
                enabled: true,
                transport: { type: "stdio", command: "fixture-hang", args: [], env: [] },
              }),
            ),
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, hangingSpawner),
          ),
        ),
        Effect.forkScoped,
      );
      yield* TestClock.adjust(AUTO_ROUTER_JUDGE_TIMEOUT);
      const result = yield* Fiber.join(fiber);
      assert.strictEqual(result.source, "fallback");
      assert.isTrue(result.judgeInvoked);
      assert.strictEqual(result.decision?.reasonCode, "JUDGE_TIMEOUT_FALLBACK");
      assert.isTrue(killed);
    }),
  );

  it.effect("circuit breaker opens when rolling overhead exceeds 1% and skips judge", () =>
    Effect.gen(function* () {
      const breaker = new AutoModelRouterCircuitBreaker({
        maxOverheadRatio: 0.01,
        windowMs: 60_000,
        cooldownMs: 30_000,
        consecutiveFailureThreshold: 3,
      });
      breaker.recordJudgeAttempt({
        nowMs: 1_000,
        judgeMs: 350,
        turnDurationMs: 20_000, // 1.75% > 1%
        ok: true,
      });
      assert.isTrue(breaker.isOpen(1_001));
      assert.isFalse(breaker.isOpen(62_000));

      let spawned = false;
      const noSpawn = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.sync(() => {
            spawned = true;
          }).pipe(Effect.andThen(Effect.die("judge must not be spawned while circuit is open"))),
        ),
      );
      const router = new AutoModelRouterService(breaker);
      breaker.recordJudgeAttempt({
        nowMs: 0,
        judgeMs: 350,
        turnDurationMs: 10_000,
        ok: true,
      });
      const result = yield* router
        .route({ telemetry: makeTelemetry() })
        .pipe(
          Effect.provide(Layer.mergeAll(settingsLayer(settingsWithServer(undefined)), noSpawn)),
        );
      assert.strictEqual(result.source, "fallback");
      assert.isTrue(result.circuitOpen);
      assert.isFalse(result.judgeInvoked);
      assert.isFalse(spawned);
    }),
  );
});
