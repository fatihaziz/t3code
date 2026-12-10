// @effect-diagnostics nodeBuiltinImport:off -- Integration tests seed real transcript and sqlite trees on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  UsageLimitSourceId,
  type ServerProvider,
  type ServerSettings as ServerSettingsContract,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CodexUsageHistory from "./CodexUsageHistory.ts";
import * as CursorAccountReader from "@t3tools/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import * as ProviderHostLive from "../provider/ProviderHostLive.ts";
import * as UsageService from "./UsageService.ts";
import * as UsageQuotaHistoryService from "./UsageQuotaHistoryService.ts";
import * as MuseSdk from "../../../../packages/provider-muse/src/server/sdk.ts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";
import { readUsageQuotaHistoryWithEfficiency } from "./quotaEfficiencyAttribution.ts";

vi.mock("../../../../packages/provider-muse/src/server/sdk.ts", async (importOriginal) => {
  const original = await importOriginal<typeof MuseSdk>();
  return {
    ...original,
    createMuseSdkHostEffect: vi.fn(() =>
      Effect.fail(
        new original.MuseSdkError({
          operation: "start",
          cause: new Error("Muse is not installed in this test"),
        }),
      ),
    ),
  };
});

function writeCodexLine(input: {
  readonly timestamp: string;
  readonly model: string;
  readonly turnId: string;
  readonly totalTokens: number;
}): string {
  const inputTokens = Math.floor(input.totalTokens * 0.7);
  const outputTokens = input.totalTokens - inputTokens;
  return (
    JSON.stringify({
      type: "session_meta",
      timestamp: input.timestamp,
      payload: { id: "codex-session" },
    }) +
    "\n" +
    JSON.stringify({
      type: "turn_context",
      timestamp: input.timestamp,
      payload: { model: input.model, turn_id: input.turnId },
    }) +
    "\n" +
    JSON.stringify({
      type: "token_usage_record",
      timestamp: input.timestamp,
      payload: {
        response_id: `resp-${input.turnId}`,
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
        },
      },
    }) +
    "\n"
  );
}

function writeClaudeLine(input: {
  readonly id: string;
  readonly timestamp: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}): string {
  return (
    JSON.stringify({
      type: "assistant",
      timestamp: input.timestamp,
      requestId: `req_${input.id}`,
      sessionId: `session_${input.id}`,
      message: {
        id: `msg_${input.id}`,
        model: input.model,
        usage: { input_tokens: input.inputTokens, output_tokens: input.outputTokens },
      },
    }) + "\n"
  );
}

function makeProvider(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly checkedAt: string;
  readonly email?: string;
  readonly workspaceId?: string;
  readonly credentialFingerprint?: string;
  readonly endpoint?: string;
  readonly windows: NonNullable<ServerProvider["usageLimits"]>["windows"];
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    displayName: input.instanceId,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      ...(input.endpoint !== undefined ? { endpoint: input.endpoint } : {}),
    },
    checkedAt: input.checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: input.checkedAt,
      windows: input.windows,
      ...(input.credentialFingerprint !== undefined
        ? { credentialFingerprint: input.credentialFingerprint }
        : {}),
    },
  };
}

function buildAttributionLayer(input: {
  readonly home: string;
  readonly prefix: string;
  readonly settings: Parameters<typeof ServerSettings.layerTest>[0];
}) {
  const settingsLayer = ServerSettings.layerTest(input.settings);
  const envLayers = Layer.mergeAll(
    Sqlite.layerMemory,
    settingsLayer,
    ServerConfig.layerTest(process.cwd(), NodePath.join(input.home, input.prefix)),
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({}),
    Layer.mock(ServerSecretStore.ServerSecretStore)({ get: () => Effect.succeedNone }),
    Layer.succeed(HostProcess.Platform, "linux"),
    Layer.succeed(HostProcess.Hostname, "quota-attr-test"),
    Layer.succeed(HostProcess.HomeDirectory, input.home),
    Layer.succeed(HostProcess.Environment, {
      HOME: input.home,
      GROK_HOME: NodePath.join(input.home, "grok"),
      PI_CODING_AGENT_DIR: NodePath.join(input.home, "pi"),
      OPENCODE_DATA_DIR: NodePath.join(input.home, "opencode"),
      ANTIGRAVITY_DATA_DIR: NodePath.join(input.home, "antigravity"),
      XDG_CONFIG_HOME: NodePath.join(input.home, "config"),
      APPDATA: NodePath.join(input.home, "config"),
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({}))),
      ),
    ),
  );
  const baseDeps = envLayers.pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  const cursorLayer = Layer.fresh(CursorUsageAccounts.layer).pipe(
    Layer.provide(CursorAccountReader.layer),
  );
  const coreDeps = cursorLayer.pipe(
    Layer.provideMerge(AntigravityUsage.layer),
    Layer.provideMerge(MuseUsageHome.layer),
    Layer.provideMerge(ProviderHostLive.layer),
    Layer.provideMerge(CodexUsageHistory.layer),
    Layer.provideMerge(baseDeps),
  );

  return Layer.provideMerge(UsageQuotaHistoryService.layer, coreDeps);
}

describe("quotaEfficiencyAttribution", () => {
  it.effect(
    "computes live 5h and 7d window efficiencies plus completed vs incomplete cycle history",
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-quota-eff-live-")),
        );
        try {
          yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00Z"));
          const codexSessions = NodePath.join(home, "codex-main", "sessions", "2026", "12", "10");
          yield* Effect.promise(() => NodeFSP.mkdir(codexSessions, { recursive: true }));

          // Prior 5h cycle window: [2026-12-10T01:00Z, 2026-12-10T06:00Z)
          // Live 5h window:        [2026-12-10T07:00Z, 2026-12-10T10:00Z) (resetsAt 12:00Z, 300m)
          // Live 7d window:        [2026-12-03T12:00Z, 2026-12-10T10:00Z) (resetsAt 12-10T12:00Z, 10080m)
          const contents =
            // Belongs to prior completed cycle + live weekly (3M tokens, incl. unpriced custom model)
            writeCodexLine({
              timestamp: "2026-12-10T03:00:00Z",
              model: "custom-unpriced-codex",
              turnId: "turn-old-cycle",
              totalTokens: 3_000_000,
            }) +
            // Belongs to BOTH live 5h and live weekly (9M tokens + 9M tokens = 18M tokens)
            writeCodexLine({
              timestamp: "2026-12-10T08:00:00Z",
              model: "gpt-5.3-codex",
              turnId: "turn-live-1",
              totalTokens: 9_000_000,
            }) +
            writeCodexLine({
              timestamp: "2026-12-10T09:15:00Z",
              model: "gpt-5.3-codex",
              turnId: "turn-live-2",
              totalTokens: 9_000_000,
            }) +
            // Future / at boundary (>= nowMs): excluded from [start, nowMs)
            writeCodexLine({
              timestamp: "2026-12-10T10:00:00Z",
              model: "gpt-5.3-codex",
              turnId: "turn-boundary",
              totalTokens: 50_000_000,
            });
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(codexSessions, "rollout-1.jsonl"), contents, "utf8"),
          );

          const codexId = ProviderInstanceId.make("codex-main");
          const settings: Partial<ServerSettingsContract> = {
            providerInstances: {
              [codexId]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "allowed",
                environment: [
                  {
                    name: "CODEX_HOME",
                    value: NodePath.join(home, "codex-main"),
                    sensitive: false,
                  },
                ],
              },
            },
          };

          const layer = buildAttributionLayer({ home, prefix: "state", settings });
          const context = yield* Layer.build(layer);
          const usage = yield* UsageService.make.pipe(Effect.provideContext(context));
          const usageQuotaHistory = Context.get(
            context,
            UsageQuotaHistoryService.UsageQuotaHistoryService,
          );
          const serverSettings = Context.get(context, ServerSettings.ServerSettingsService);

          // Seed:
          // - "primary" complete 5h cycle [01:00Z, 06:00Z): started at 01:05Z (within 15m of start)
          //   and ended at 05:55Z (within 15m of 06:00Z reset), peak 20%, lastUsedPercent 15%.
          // - "partial-win" mid-cycle observation at 05:50Z only -> completeness "partial" when closed.
          const oldProviderStart = makeProvider({
            instanceId: "codex-main",
            driver: "codex",
            checkedAt: "2026-12-10T01:05:00Z",
            email: "dev@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h Session",
                usedPercent: 20,
                resetsAt: "2026-12-10T06:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          yield* usageQuotaHistory.recordProviderSnapshot(oldProviderStart, {
            nowMs: Date.parse("2026-12-10T01:05:00Z"),
          });
          const oldDrop = makeProvider({
            ...oldProviderStart,
            checkedAt: "2026-12-10T05:55:00Z",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h Session",
                usedPercent: 15,
                resetsAt: "2026-12-10T06:00:00Z",
                windowDurationMins: 300,
              },
              {
                id: "partial-win",
                kind: "session",
                label: "Partial Closed",
                usedPercent: 12,
                resetsAt: "2026-12-10T06:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          yield* usageQuotaHistory.recordProviderSnapshot(oldDrop, {
            nowMs: Date.parse("2026-12-10T05:55:00Z"),
          });

          // Roll over -> closes old 5h cycle as "complete", partial-win as "partial",
          // and opens new live 5h + 7d + <1% cycles.
          const liveProvider = makeProvider({
            instanceId: "codex-main",
            driver: "codex",
            checkedAt: "2026-12-10T09:50:00Z",
            email: "dev@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h Session",
                usedPercent: 10,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
              {
                id: "partial-win",
                kind: "session",
                label: "Partial Closed",
                usedPercent: 0,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
              {
                id: "secondary",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 50,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 10_080,
              },
              {
                id: "minor",
                kind: "other",
                label: "Sub-1%",
                usedPercent: 0.5,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          yield* usageQuotaHistory.recordProviderSnapshot(liveProvider, {
            nowMs: Date.parse("2026-12-10T09:50:00Z"),
          });

          // Default call with includeTokenEfficiency omitted skips attribution overhead.
          const plain = yield* readUsageQuotaHistoryWithEfficiency(undefined, {
            usageQuotaHistory,
            usage,
            providerRegistry: { getProviders: Effect.succeed([liveProvider]) },
            usageLimitSources: { current: Effect.succeed([]) },
            serverSettings,
          });
          assert.isUndefined(plain.windowEfficiencies);
          assert.isTrue(plain.cycles.every((cycle) => cycle.tokenEfficiency === undefined));

          // Enriched call returns live estimates + completed cycle estimate + open partial unavailable.
          const enriched = yield* readUsageQuotaHistoryWithEfficiency(
            { includeTokenEfficiency: true },
            {
              usageQuotaHistory,
              usage,
              providerRegistry: { getProviders: Effect.succeed([liveProvider]) },
              usageLimitSources: { current: Effect.succeed([]) },
              serverSettings,
            },
          );

          const effPrimary = enriched.windowEfficiencies?.find((w) => w.windowId === "primary");
          assert.deepStrictEqual(effPrimary?.tokenEfficiency, {
            kind: "estimate",
            tokensPerPercent: 1_800_000,
            tokens: 18_000_000,
            percentUsed: 10,
            windowStart: "2026-12-10T07:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });

          const effWeekly = enriched.windowEfficiencies?.find((w) => w.windowId === "secondary");
          assert.deepStrictEqual(effWeekly?.tokenEfficiency, {
            kind: "estimate",
            tokensPerPercent: 420_000,
            tokens: 21_000_000,
            percentUsed: 50,
            windowStart: "2026-12-03T12:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });

          const effMinor = enriched.windowEfficiencies?.find((w) => w.windowId === "minor");
          assert.deepStrictEqual(effMinor?.tokenEfficiency, {
            kind: "unavailable",
            reason: "below_min_percent",
          });

          // Completed prior cycle used lastUsedPercent (15%) with 3M tokens => 200k tokens/1%.
          const closedCycle = enriched.cycles.find(
            (cycle) => cycle.windowId === "primary" && cycle.closedAt !== null,
          );
          assert.strictEqual(closedCycle?.lastUsedPercent, 15);
          assert.deepStrictEqual(closedCycle?.tokenEfficiency, {
            kind: "estimate",
            tokensPerPercent: 200_000,
            tokens: 3_000_000,
            percentUsed: 15,
            windowStart: "2026-12-10T01:00:00.000Z",
            windowEnd: "2026-12-10T06:00:00.000Z",
          });

          // Open cycle is incomplete -> incomplete_history.
          const openCycle = enriched.cycles.find(
            (cycle) => cycle.windowId === "primary" && cycle.closedAt === null,
          );
          assert.deepStrictEqual(openCycle?.tokenEfficiency, {
            kind: "unavailable",
            reason: "incomplete_history",
          });

          // Closed partial cycle also returns incomplete_history.
          const partialClosedCycle = enriched.cycles.find(
            (cycle) => cycle.windowId === "partial-win" && cycle.closedAt !== null,
          );
          assert.strictEqual(partialClosedCycle?.completeness, "partial");
          assert.deepStrictEqual(partialClosedCycle?.tokenEfficiency, {
            kind: "unavailable",
            reason: "incomplete_history",
          });
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "enforces per-account isolation, shared-dir ambiguity, denied access, usage_outside_t3, epoch rotation, and Antigravity partial",
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-quota-eff-edge-")),
        );
        try {
          yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00Z"));
          const workDir = NodePath.join(home, "codex-work");
          const personalDir = NodePath.join(home, "codex-personal");
          const claudeDir = NodePath.join(home, "claude-main");
          const emptyCodexDir = NodePath.join(home, "codex-outside");
          const agDir = NodePath.join(home, "ag-empty", "conversations");
          yield* Effect.promise(() =>
            Promise.all([
              NodeFSP.mkdir(NodePath.join(workDir, "sessions", "2026", "12", "10"), {
                recursive: true,
              }),
              NodeFSP.mkdir(NodePath.join(personalDir, "sessions", "2026", "12", "10"), {
                recursive: true,
              }),
              NodeFSP.mkdir(NodePath.join(claudeDir, "projects", "proj-a"), { recursive: true }),
              NodeFSP.mkdir(agDir, { recursive: true }),
            ]),
          );

          yield* Effect.promise(() =>
            Promise.all([
              NodeFSP.writeFile(
                NodePath.join(workDir, "sessions", "2026", "12", "10", "w.jsonl"),
                writeCodexLine({
                  timestamp: "2026-12-10T08:00:00Z",
                  model: "gpt-5.3-codex",
                  turnId: "work-turn",
                  totalTokens: 10_000_000,
                }),
                "utf8",
              ),
              NodeFSP.writeFile(
                NodePath.join(personalDir, "sessions", "2026", "12", "10", "p.jsonl"),
                writeCodexLine({
                  timestamp: "2026-12-10T08:00:00Z",
                  model: "gpt-5.3-codex",
                  turnId: "personal-turn",
                  totalTokens: 20_000_000,
                }),
                "utf8",
              ),
              NodeFSP.writeFile(
                NodePath.join(claudeDir, "projects", "proj-a", "c.jsonl"),
                writeClaudeLine({
                  id: "sonnet-1",
                  timestamp: "2026-12-10T08:30:00Z",
                  model: "claude-sonnet-4-5",
                  inputTokens: 1_000_000,
                  outputTokens: 500_000,
                }) +
                  writeClaudeLine({
                    id: "opus-1",
                    timestamp: "2026-12-10T08:45:00Z",
                    model: "claude-opus-4-6",
                    inputTokens: 2_000_000,
                    outputTokens: 1_000_000,
                  }),
                "utf8",
              ),
            ]),
          );

          // Seed Antigravity DB file with zero extractable usage tables -> status: "partial", scannedFiles: 0.
          const db = new NodeSqlite.DatabaseSync(NodePath.join(agDir, "empty.db"));
          try {
            db.exec("CREATE TABLE other (id INTEGER)");
          } finally {
            db.close();
          }

          const settings: Partial<ServerSettingsContract> = {
            providerInstances: {
              [ProviderInstanceId.make("codex-work")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "allowed",
                environment: [{ name: "CODEX_HOME", value: workDir, sensitive: false }],
              },
              // Second instance sharing workDir with conflicting identity -> account_mismatch
              [ProviderInstanceId.make("codex-shared-other")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "allowed",
                environment: [{ name: "CODEX_HOME", value: workDir, sensitive: false }],
              },
              [ProviderInstanceId.make("codex-personal")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "allowed",
                environment: [{ name: "CODEX_HOME", value: personalDir, sensitive: false }],
              },
              [ProviderInstanceId.make("codex-denied")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "denied",
                environment: [{ name: "CODEX_HOME", value: personalDir, sensitive: false }],
              },
              [ProviderInstanceId.make("codex-outside")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "allowed",
                environment: [{ name: "CODEX_HOME", value: emptyCodexDir, sensitive: false }],
              },
              [ProviderInstanceId.make("claude-main")]: {
                driver: ProviderDriverKind.make("claudeAgent"),
                enabled: true,
                usageAccess: "allowed",
                environment: [{ name: "CLAUDE_CONFIG_DIR", value: claudeDir, sensitive: false }],
              },
              [ProviderInstanceId.make("antigravity-main")]: {
                driver: ProviderDriverKind.make("antigravity"),
                enabled: true,
                usageAccess: "allowed",
                environment: [
                  {
                    name: "ANTIGRAVITY_DATA_DIR",
                    value: NodePath.join(home, "ag-empty"),
                    sensitive: false,
                  },
                ],
              },
            },
          };

          const layer = buildAttributionLayer({ home, prefix: "state", settings });
          const context = yield* Layer.build(layer);
          const usage = yield* UsageService.make.pipe(Effect.provideContext(context));
          const usageQuotaHistory = Context.get(
            context,
            UsageQuotaHistoryService.UsageQuotaHistoryService,
          );
          const serverSettings = Context.get(context, ServerSettings.ServerSettingsService);

          const workProvider = makeProvider({
            instanceId: "codex-work",
            driver: "codex",
            checkedAt: "2026-12-10T09:50:00Z",
            email: "work@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h",
                usedPercent: 10,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          const sharedOtherProvider = makeProvider({
            instanceId: "codex-shared-other",
            driver: "codex",
            checkedAt: "2026-12-10T09:50:00Z",
            email: "other@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h",
                usedPercent: 10,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          const personalProvider = makeProvider({
            instanceId: "codex-personal",
            driver: "codex",
            checkedAt: "2026-12-10T09:50:00Z",
            email: "personal@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h",
                usedPercent: 10,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          const deniedProvider = makeProvider({
            instanceId: "codex-denied",
            driver: "codex",
            checkedAt: "2026-12-10T09:50:00Z",
            email: "denied@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h",
                usedPercent: 10,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          const outsideProvider = makeProvider({
            instanceId: "codex-outside",
            driver: "codex",
            checkedAt: "2026-12-10T09:50:00Z",
            email: "outside@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h",
                usedPercent: 25,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });
          const claudeProvider = makeProvider({
            instanceId: "claude-main",
            driver: "claudeAgent",
            checkedAt: "2026-12-10T09:50:00Z",
            email: "claude@example.com",
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "5h",
                usedPercent: 10,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
              {
                id: "seven_day_sonnet",
                kind: "weekly",
                label: "Weekly Sonnet",
                usedPercent: 10,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 10_080,
              },
            ],
          });
          const antigravityProvider = makeProvider({
            instanceId: "antigravity-main",
            driver: "antigravity",
            checkedAt: "2026-12-10T09:50:00Z",
            windows: [
              {
                id: "gemini-pro",
                kind: "session",
                label: "Gemini",
                usedPercent: 15,
                resetsAt: "2026-12-10T12:00:00Z",
                windowDurationMins: 300,
              },
            ],
          });

          // Simulate epoch rotation on claude-main inside the current 5h window? First test clean without rotation,
          // then test rotation below!
          const liveProviders = [
            workProvider,
            sharedOtherProvider,
            personalProvider,
            deniedProvider,
            outsideProvider,
            claudeProvider,
            antigravityProvider,
          ];
          const res1 = yield* readUsageQuotaHistoryWithEfficiency(
            { includeTokenEfficiency: true },
            {
              usageQuotaHistory,
              usage,
              providerRegistry: { getProviders: Effect.succeed(liveProviders) },
              usageLimitSources: { current: Effect.succeed([]) },
              serverSettings,
            },
          );

          const findEff = (target: string, windowId: string) =>
            res1.windowEfficiencies?.find(
              (w) => w.scopeTargetKey === target && w.windowId === windowId,
            )?.tokenEfficiency;

          // Shared dir across codex-work and codex-shared-other triggers account_mismatch on both.
          assert.deepStrictEqual(findEff("provider:codex-work", "primary"), {
            kind: "unavailable",
            reason: "account_mismatch",
          });
          assert.deepStrictEqual(findEff("provider:codex-shared-other", "primary"), {
            kind: "unavailable",
            reason: "account_mismatch",
          });
          // codex-personal is cleanly isolated (even though codex-denied also referenced personalDir,
          // codex-denied has usageAccess: "denied" -> ignored by directory sharing and returns tokens_missing itself).
          assert.deepStrictEqual(findEff("provider:codex-personal", "primary"), {
            kind: "estimate",
            tokensPerPercent: 2_000_000,
            tokens: 20_000_000,
            percentUsed: 10,
            windowStart: "2026-12-10T07:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });
          assert.deepStrictEqual(findEff("provider:codex-denied", "primary"), {
            kind: "unavailable",
            reason: "tokens_missing",
          });
          assert.deepStrictEqual(findEff("provider:codex-outside", "primary"), {
            kind: "unavailable",
            reason: "usage_outside_t3",
          });
          // Claude scoped window isolation: 5h sums Sonnet + Opus = 4.5M -> 450K/1%;
          // seven_day_sonnet sums ONLY Sonnet = 1.5M -> 150K/1%.
          assert.deepStrictEqual(findEff("provider:claude-main", "five_hour"), {
            kind: "estimate",
            tokensPerPercent: 450_000,
            tokens: 4_500_000,
            percentUsed: 10,
            windowStart: "2026-12-10T07:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });
          assert.deepStrictEqual(findEff("provider:claude-main", "seven_day_sonnet"), {
            kind: "estimate",
            tokensPerPercent: 150_000,
            tokens: 1_500_000,
            percentUsed: 10,
            windowStart: "2026-12-03T12:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });
          // Antigravity empty DB extraction -> tokens_missing.
          assert.deepStrictEqual(findEff("provider:antigravity-main", "gemini-pro"), {
            kind: "unavailable",
            reason: "tokens_missing",
          });

          // Record an overlapping auth transition on codex-personal inside [07:00Z, 10:00Z) -> flips to account_mismatch.
          yield* usageQuotaHistory.recordProviderSnapshot(personalProvider, {
            nowMs: Date.parse("2026-12-10T08:10:00Z"),
          });
          yield* usageQuotaHistory.recordAuthTransition({
            scopeTargetKey: "provider:codex-personal",
            event: "onSignedIn",
            occurredAt: "2026-12-10T08:30:00Z",
            identity: { email: "personal@example.com" },
          });
          yield* usageQuotaHistory.recordProviderSnapshot(personalProvider, {
            nowMs: Date.parse("2026-12-10T09:50:00Z"),
          });

          const res2 = yield* readUsageQuotaHistoryWithEfficiency(
            { includeTokenEfficiency: true, sinceTime: "2026-12-10T09:00:00Z" },
            {
              usageQuotaHistory,
              usage,
              providerRegistry: { getProviders: Effect.succeed([personalProvider]) },
              usageLimitSources: { current: Effect.succeed([]) },
              serverSettings,
            },
          );
          // Even when sinceTime filters out the 08:30 cycle from returned cycles,
          // attribution still detects the overlapping prior-epoch cycle inside [07:00Z, 10:00Z).
          assert.deepStrictEqual(
            res2.windowEfficiencies?.find(
              (w) => w.scopeTargetKey === "provider:codex-personal" && w.windowId === "primary",
            )?.tokenEfficiency,
            { kind: "unavailable", reason: "account_mismatch" },
          );
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "attributes single CLIProxy hub account by endpoint, marks multi-account hub pools ambiguous, and isolates Cursor windows",
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-quota-eff-hub-")),
        );
        try {
          yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00Z"));
          const singleHubId = UsageLimitSourceId.make("hub-single");
          const multiHubId = UsageLimitSourceId.make("hub-multi");
          const claudeSingleId = ProviderInstanceId.make("claude-single");
          const codexPooledId = ProviderInstanceId.make("codex-pooled");
          const cursorOkId = ProviderInstanceId.make("cursor-ok");
          const cursorNoKeyId = ProviderInstanceId.make("cursor-nokey");

          const settings: Partial<ServerSettingsContract> = {
            providerInstances: {
              [claudeSingleId]: {
                driver: ProviderDriverKind.make("claudeAgent"),
                enabled: true,
                usageAccess: "allowed",
              },
              [codexPooledId]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "allowed",
              },
              [cursorOkId]: {
                driver: ProviderDriverKind.make("cursor"),
                enabled: true,
                usageAccess: "allowed",
              },
              [cursorNoKeyId]: {
                driver: ProviderDriverKind.make("cursor"),
                enabled: true,
                usageAccess: "allowed",
              },
            },
            usageLimitSources: {
              [singleHubId]: {
                kind: "cliproxy",
                url: "http://127.0.0.1:8317",
                managementKey: "k",
                enabled: true,
              },
              [multiHubId]: {
                kind: "cliproxy",
                url: "http://127.0.0.1:8318",
                managementKey: "k",
                enabled: true,
              },
            },
          };

          const layer = buildAttributionLayer({ home, prefix: "state", settings });
          const context = yield* Layer.build(layer);
          const usageQuotaHistory = Context.get(
            context,
            UsageQuotaHistoryService.UsageQuotaHistoryService,
          );
          const serverSettings = Context.get(context, ServerSettings.ServerSettingsService);

          const hubSnapshots: UsageLimitSourceSnapshot[] = [
            {
              id: singleHubId,
              kind: "cliproxy",
              label: "Single Hub",
              origin: "http://127.0.0.1:8317",
              endpoint: "http://127.0.0.1:8317",
              checkedAt: "2026-12-10T09:50:00Z",
              accounts: [
                {
                  id: "acct-claude.json",
                  driver: ProviderDriverKind.make("claudeAgent"),
                  email: "hub-claude@example.com",
                  usageLimits: {
                    checkedAt: "2026-12-10T09:50:00Z",
                    windows: [
                      {
                        id: "five_hour",
                        kind: "session",
                        label: "5h",
                        usedPercent: 10,
                        resetsAt: "2026-12-10T12:00:00Z",
                        windowDurationMins: 300,
                      },
                    ],
                  },
                },
              ],
            },
            {
              id: multiHubId,
              kind: "cliproxy",
              label: "Pool Hub",
              origin: "http://127.0.0.1:8318",
              endpoint: "http://127.0.0.1:8318",
              checkedAt: "2026-12-10T09:50:00Z",
              accounts: [
                {
                  id: "pool-a.json",
                  driver: ProviderDriverKind.make("codex"),
                  email: "pool-a@example.com",
                  usageLimits: {
                    checkedAt: "2026-12-10T09:50:00Z",
                    windows: [
                      {
                        id: "primary",
                        kind: "session",
                        label: "5h",
                        usedPercent: 12,
                        resetsAt: "2026-12-10T12:00:00Z",
                        windowDurationMins: 300,
                      },
                    ],
                  },
                },
                {
                  id: "pool-b.json",
                  driver: ProviderDriverKind.make("codex"),
                  email: "pool-b@example.com",
                  usageLimits: {
                    checkedAt: "2026-12-10T09:50:00Z",
                    windows: [
                      {
                        id: "primary",
                        kind: "session",
                        label: "5h",
                        usedPercent: 18,
                        resetsAt: "2026-12-10T12:00:00Z",
                        windowDurationMins: 300,
                      },
                    ],
                  },
                },
              ],
            },
          ];

          const providers: ServerProvider[] = [
            makeProvider({
              instanceId: "claude-single",
              driver: "claudeAgent",
              checkedAt: "2026-12-10T09:50:00Z",
              endpoint: "http://127.0.0.1:8317",
              windows: [],
            }),
            makeProvider({
              instanceId: "codex-pooled",
              driver: "codex",
              checkedAt: "2026-12-10T09:50:00Z",
              endpoint: "http://127.0.0.1:8318",
              windows: [],
            }),
            makeProvider({
              instanceId: "cursor-ok",
              driver: "cursor",
              checkedAt: "2026-12-10T09:50:00Z",
              windows: [
                {
                  id: "autoPercentUsed",
                  kind: "monthly",
                  label: "Cursor Models",
                  usedPercent: 10,
                  resetsAt: "2026-12-15T00:00:00Z",
                  windowDurationMins: 43_200,
                },
                {
                  id: "apiPercentUsed",
                  kind: "monthly",
                  label: "Other Models",
                  usedPercent: 20,
                  resetsAt: "2026-12-15T00:00:00Z",
                  windowDurationMins: 43_200,
                },
              ],
            }),
            makeProvider({
              instanceId: "cursor-nokey",
              driver: "cursor",
              checkedAt: "2026-12-10T09:50:00Z",
              windows: [
                {
                  id: "totalPercentUsed",
                  kind: "monthly",
                  label: "Overall",
                  usedPercent: 30,
                  resetsAt: "2026-12-15T00:00:00Z",
                  windowDurationMins: 43_200,
                },
              ],
            }),
          ];

          const res = yield* readUsageQuotaHistoryWithEfficiency(
            { includeTokenEfficiency: true },
            {
              usageQuotaHistory,
              usage: {
                queryTokenAttribution: () =>
                  Effect.succeed({
                    records: [
                      {
                        provider: "claude",
                        timestampMs: Date.parse("2026-12-10T08:00:00Z"),
                        model: "claude-sonnet-4-5",
                        tokens: 5_000_000,
                        instanceIds: [claudeSingleId],
                        sourceDir: "/fake/claude-single",
                      },
                      {
                        provider: "codex",
                        timestampMs: Date.parse("2026-12-10T08:00:00Z"),
                        model: "gpt-5.3-codex",
                        tokens: 4_000_000,
                        instanceIds: [codexPooledId],
                        sourceDir: "/fake/codex-pooled",
                      },
                      {
                        provider: "cursor",
                        timestampMs: Date.parse("2026-12-10T08:00:00Z"),
                        model: "composer-1",
                        tokens: 1_000_000,
                        instanceIds: [cursorOkId],
                        sourceDir: "cursor://account/ok",
                      },
                      {
                        provider: "cursor",
                        timestampMs: Date.parse("2026-12-10T08:00:00Z"),
                        model: "claude-4.5-sonnet",
                        tokens: 4_000_000,
                        instanceIds: [cursorOkId],
                        sourceDir: "cursor://account/ok",
                      },
                    ],
                    sources: [
                      {
                        provider: "claude",
                        dir: "/fake/claude-single",
                        status: "ok",
                        scannedFiles: 1,
                        malformedRecords: [],
                        refreshing: false,
                        instanceIds: [claudeSingleId],
                      },
                      {
                        provider: "codex",
                        dir: "/fake/codex-pooled",
                        status: "ok",
                        scannedFiles: 1,
                        malformedRecords: [],
                        refreshing: false,
                        instanceIds: [codexPooledId],
                      },
                      {
                        provider: "cursor",
                        dir: "cursor://account/ok",
                        status: "ok",
                        scannedFiles: 1,
                        malformedRecords: [],
                        refreshing: false,
                        instanceIds: [cursorOkId],
                      },
                    ],
                    dirsByInstanceId: new Map([
                      [claudeSingleId, ["/fake/claude-single"]],
                      [codexPooledId, ["/fake/codex-pooled"]],
                      [cursorOkId, ["cursor://account/ok"]],
                    ]),
                  }),
              },
              providerRegistry: { getProviders: Effect.succeed(providers) },
              usageLimitSources: { current: Effect.succeed(hubSnapshots) },
              serverSettings,
            },
          );

          const findEff = (target: string, windowId: string) =>
            res.windowEfficiencies?.find(
              (w) => w.scopeTargetKey === target && w.windowId === windowId,
            )?.tokenEfficiency;

          assert.deepStrictEqual(
            findEff("usageLimitSource:hub-single:acct-claude.json", "five_hour"),
            {
              kind: "estimate",
              tokensPerPercent: 500_000,
              tokens: 5_000_000,
              percentUsed: 10,
              windowStart: "2026-12-10T07:00:00.000Z",
              windowEnd: "2026-12-10T10:00:00.000Z",
            },
          );
          assert.deepStrictEqual(findEff("usageLimitSource:hub-multi:pool-a.json", "primary"), {
            kind: "unavailable",
            reason: "account_mismatch",
          });
          assert.deepStrictEqual(findEff("usageLimitSource:hub-multi:pool-b.json", "primary"), {
            kind: "unavailable",
            reason: "account_mismatch",
          });
          assert.deepStrictEqual(findEff("provider:cursor-ok", "autoPercentUsed"), {
            kind: "estimate",
            tokensPerPercent: 100_000,
            tokens: 1_000_000,
            percentUsed: 10,
            windowStart: "2026-11-15T00:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });
          assert.deepStrictEqual(findEff("provider:cursor-ok", "apiPercentUsed"), {
            kind: "estimate",
            tokensPerPercent: 200_000,
            tokens: 4_000_000,
            percentUsed: 20,
            windowStart: "2026-11-15T00:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });
          assert.deepStrictEqual(findEff("provider:cursor-nokey", "totalPercentUsed"), {
            kind: "unavailable",
            reason: "tokens_missing",
          });
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "produces consistent quota efficiency attribution across repeated 500-event reads",
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-quota-eff-bench-")),
        );
        try {
          yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00Z"));
          const dir = NodePath.join(home, "codex-bench", "sessions", "2026", "12", "10");
          yield* Effect.promise(() => NodeFSP.mkdir(dir, { recursive: true }));

          const lines: string[] = [];
          const baseMs = Date.parse("2026-12-10T06:00:00Z");
          for (let i = 0; i < 500; i++) {
            lines.push(
              writeCodexLine({
                timestamp: DateTime.formatIso(DateTime.makeUnsafe(baseMs + i * 20_000)),
                model: "gpt-5.3-codex",
                turnId: `bench-${i}`,
                totalTokens: 10_000,
              }),
            );
          }
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(dir, "bench.jsonl"), lines.join(""), "utf8"),
          );

          const codexId = ProviderInstanceId.make("codex-bench");
          const settings: Partial<ServerSettingsContract> = {
            providerInstances: {
              [codexId]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                usageAccess: "allowed",
                environment: [
                  {
                    name: "CODEX_HOME",
                    value: NodePath.join(home, "codex-bench"),
                    sensitive: false,
                  },
                ],
              },
            },
          };

          const layer = buildAttributionLayer({ home, prefix: "state", settings });
          const context = yield* Layer.build(layer);
          const usage = yield* UsageService.make.pipe(Effect.provideContext(context));
          const usageQuotaHistory = Context.get(
            context,
            UsageQuotaHistoryService.UsageQuotaHistoryService,
          );
          const serverSettings = Context.get(context, ServerSettings.ServerSettingsService);

          const benchProvider = makeProvider({
            instanceId: "codex-bench",
            driver: "codex",
            checkedAt: "2026-12-10T09:55:00Z",
            email: "bench@example.com",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h",
                usedPercent: 25,
                resetsAt: "2026-12-10T11:00:00Z",
                windowDurationMins: 300,
              },
              {
                id: "secondary",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 50,
                resetsAt: "2026-12-10T11:00:00Z",
                windowDurationMins: 10_080,
              },
            ],
          });

          // Warm cache once, then repeat 25 consecutive invocations for stability across 500 events.
          const warmup = yield* readUsageQuotaHistoryWithEfficiency(
            { includeTokenEfficiency: true },
            {
              usageQuotaHistory,
              usage,
              providerRegistry: { getProviders: Effect.succeed([benchProvider]) },
              usageLimitSources: { current: Effect.succeed([]) },
              serverSettings,
            },
          );
          assert.deepStrictEqual(warmup.windowEfficiencies?.[0]?.tokenEfficiency, {
            kind: "estimate",
            tokensPerPercent: 200_000,
            tokens: 5_000_000,
            percentUsed: 25,
            windowStart: "2026-12-10T06:00:00.000Z",
            windowEnd: "2026-12-10T10:00:00.000Z",
          });

          for (let i = 0; i < 25; i++) {
            const next = yield* readUsageQuotaHistoryWithEfficiency(
              { includeTokenEfficiency: true },
              {
                usageQuotaHistory,
                usage,
                providerRegistry: { getProviders: Effect.succeed([benchProvider]) },
                usageLimitSources: { current: Effect.succeed([]) },
                serverSettings,
              },
            );
            assert.deepStrictEqual(next.windowEfficiencies, warmup.windowEfficiencies);
          }
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true }));
        }
      }),
  );
});
