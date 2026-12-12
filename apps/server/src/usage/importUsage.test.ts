// oxlint-disable effecttsgo/node-builtin-import -- Exercises real SQLite WALs and transcript files.
import * as NodeFS from "node:fs";
import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { EMPTY_TOTALS, type UsageRecord } from "@t3tools/provider-core/server/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import migration from "../persistence/Migrations/140_UsageImports.ts";
import { runUsageImport } from "./importUsage.ts";
import { piUsageFormat } from "@t3tools/provider-pi/server/usage";
import { makeReconciler, purgeUsageImports, readUsageImports } from "./usageImports.ts";

const timestamp = "2026-01-02T03:04:05.678Z";
const timestampMs = Date.parse(timestamp);
const record: UsageRecord = {
  timestampMs,
  provider: "codex",
  model: "gpt",
  totals: { ...EMPTY_TOTALS, uncachedInputTokens: 10, outputTokens: 2 },
  speed: "standard",
  reportedCostUsd: null,
  dedupeKey: null,
  sessionId: "",
};
it("retains occurrence ranks and surfaces uncertain overlaps without merging", () => {
  const matcher = makeReconciler();
  matcher.native(record);
  matcher.native(record);
  const omp = { source: "omp", upstream: "codex", record } as const;
  const router = { ...omp, source: "9router" } as const;
  const result = matcher.imports([
    omp,
    omp,
    omp,
    router,
    router,
    { ...router, record: { ...record, model: "different" } },
  ]);
  assert.equal(result.matched, 4);
  assert.equal(result.ambiguous, 1);
  assert.equal([...result.groups.values()].flat().length, 2);
});

it.effect(
  "imports WAL and title-prefixed transcripts atomically, rescans corrections and reverses by owner",
  () =>
    Effect.gen(function* () {
      const root = NodePath.resolve("tmp");
      NodeFS.mkdirSync(root, { recursive: true });
      const stateDir = NodeFS.mkdtempSync(NodePath.join(root, "usage-"));
      const dbPath = NodePath.join(stateDir, "state.sqlite");
      const sourcePath = NodePath.join(stateDir, "router.sqlite");
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        usageHistoryRetentionDays: "unlimited" as const,
        providerInstances: {},
      };
      const router = {
        dbPath,
        stateDir,
        sourcePath,
        settings,
        nowMs: timestampMs,
        source: "9router",
        mode: "apply",
      } as const;
      const omp = { ...router, source: "omp", sourcePath: stateDir } as const;
      const writer = new NodeSqlite.DatabaseSync(sourcePath);
      const layer = NodeSqliteClient.layer({ filename: dbPath });
      try {
        writer.exec(
          "PRAGMA journal_mode=WAL;CREATE TABLE usageHistory(id INTEGER PRIMARY KEY,timestamp TEXT, provider TEXT,model TEXT,promptTokens INTEGER,completionTokens INTEGER,cost REAL)",
        );
        const insert = writer.prepare("INSERT INTO usageHistory VALUES(?,?,?,?,?,?,?)");
        for (const id of [1, 2]) insert.run(id, timestamp, "codex", "gpt", 10, 2, 0);
        assert.equal(
          (yield* Effect.promise(() => runUsageImport({ ...router, mode: "preview" }))).inserted,
          2,
        );
        assert.isFalse(NodeFS.existsSync(dbPath));
        yield* migration.pipe(Effect.provide(layer));
        const initial = yield* Effect.promise(() => runUsageImport(router));
        assert.deepEqual(initial.raw, { rows: 2, tokens: 24 });
        assert.equal(initial.retainedTokens, 24);
        const again = yield* Effect.promise(() => runUsageImport(router));
        assert.equal(again.inserted, 0);
        assert.equal(again.scanned, 0);
        const event = { provider: "openai-codex", model: "gpt", usage: { input: 10, output: 2 } };
        const body =
          [
            { type: "title" },
            { type: "session", id: "session" },
            { type: "message", timestamp, id: "one", message: { role: "assistant", ...event } },
            { type: "model_usage", timestamp, id: "two", ...event },
            { type: "message", timestamp, id: "task", message: { role: "toolResult", ...event } },
          ]
            .map((row) => JSON.stringify(row))
            .join("\n") + "\n";
        const file = NodePath.join(stateDir, "a.jsonl");
        NodeFS.writeFileSync(file, body);
        NodeFS.writeFileSync(NodePath.join(stateDir, "b.jsonl"), body);
        yield* Effect.promise(() =>
          NodeAssert.rejects(
            runUsageImport(omp, () => {
              throw new Error("quota failure");
            }),
          ),
        );
        assert.equal(
          (yield* Effect.promise(() => runUsageImport({ ...omp, mode: "preview" }))).inserted,
          2,
        );
        const applied = yield* Effect.promise(() =>
          runUsageImport(omp, (_db, mode, args) => {
            assert.equal(mode, "apply");
            assert.equal(args.settings, settings);
            return { added: 1 };
          }),
        );
        assert.equal(applied.inserted, 2);
        assert.equal(applied.matched, 2);
        const pi = piUsageFormat.parseLine(body.split("\n")[2]!, { sessionId: "session" })[0]!;
        const imported = yield* Effect.gen(function* () {
          return yield* readUsageImports(
            yield* SqlClient.SqlClient,
            0,
            timestampMs + 1,
            0,
            new Set(),
          );
        }).pipe(Effect.provide(layer));
        for (const rows of [imported, imported.toReversed()]) {
          const matcher = makeReconciler();
          matcher.native(pi);
          const { groups } = matcher.imports(rows);
          assert.equal([...groups.values()].flat().length, 1);
        }
        assert.equal(applied.netImportedTokens, 24);
        assert.equal((yield* Effect.promise(() => runUsageImport(omp))).scanned, 0);
        NodeFS.appendFileSync(
          file,
          JSON.stringify({ type: "model_usage", timestamp, id: "three", ...event }) + "\n",
        );
        assert.equal((yield* Effect.promise(() => runUsageImport(omp))).inserted, 1);
        writer.exec("UPDATE usageHistory SET promptTokens=20 WHERE id=1");
        const corrected = yield* Effect.promise(() => runUsageImport(router));
        assert.equal(corrected.corrected, 1);
        assert.equal(corrected.retainedTokens, 34);
        writer.exec(
          "UPDATE usageHistory SET timestamp='2026-01-02T03:05:00.000Z',provider='private-custom-alias' WHERE id=1",
        );
        const recycled = yield* Effect.promise(() => runUsageImport(router));
        assert.equal(recycled.inserted, 1);
        assert.equal(recycled.corrected, 0);
        const replacement = NodePath.join(stateDir, "replacement.sqlite");
        const second = new NodeSqlite.DatabaseSync(replacement);
        try {
          second.exec(
            "CREATE TABLE usageHistory(id INTEGER PRIMARY KEY,timestamp TEXT,provider TEXT,model TEXT,promptTokens INTEGER,completionTokens INTEGER,cost REAL)",
          );
          second
            .prepare("INSERT INTO usageHistory VALUES (1,?,'codex','gpt',10,2,0)")
            .run(timestamp);
        } finally {
          second.close();
        }
        assert.equal(
          (yield* Effect.promise(() => runUsageImport({ ...router, sourcePath: replacement })))
            .inserted,
          1,
        );
        const target = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          assert.equal(
            target
              .prepare(
                "SELECT COUNT(*) n FROM usage_imports WHERE upstream='private-custom-alias' OR record LIKE '%private-custom-alias%'",
              )
              .get()?.n,
            0,
          );
        } finally {
          target.close();
        }
        assert.equal(
          (yield* Effect.promise(() => runUsageImport({ ...router, mode: "preview-delete" })))
            .removed,
          4,
        );
        assert.equal(
          (yield* Effect.promise(() => runUsageImport({ ...router, mode: "delete" }))).removed,
          4,
        );
        assert.equal((yield* Effect.promise(() => runUsageImport(omp))).retainedRows, 3);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.equal((yield* readUsageImports(sql, 0, timestampMs + 1, 0, new Set())).length, 3);
          yield* purgeUsageImports(sql, new Set(["codex"]));
          assert.equal((yield* readUsageImports(sql, 0, timestampMs + 1, 0, new Set())).length, 0);
        }).pipe(Effect.provide(layer));
        assert.equal((yield* Effect.promise(() => runUsageImport(omp))).inserted, 3);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.equal(
            (yield* readUsageImports(sql, 0, timestampMs + 2, timestampMs + 1, new Set())).length,
            0,
          );
        }).pipe(Effect.provide(layer));
      } finally {
        writer.close();
        NodeFS.rmSync(stateDir, { recursive: true, force: true });
      }
    }),
);
