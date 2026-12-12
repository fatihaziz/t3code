// oxlint-disable effecttsgo/node-builtin-import -- Benchmark creates isolated temp directories for Headroom state.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePerfHooks from "node:perf_hooks";
import { afterAll, describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { resolveHeadroomBinary } from "./HeadroomProtocol2.ts";
import * as TokenSaverService from "./TokenSaverService.ts";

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

function makeCiLogFixture(label: string, lineCount: number): string {
  const lines = Array.from(
    { length: lineCount },
    (_, i) =>
      `[2026-12-09T13:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.123Z] INFO  worker-${i % 4} [${label}] Compiling and verifying package @t3tools/pkg-${i % 9} chunk=${i} status=ok duration=${12 + (i % 40)}ms`,
  );
  lines.push(
    `[2026-12-09T13:59:59.999Z] ERROR runner [${label}] FAIL apps/server/src/test.ts: expected 200 received 500`,
  );
  return `${lines.join("\n")}\n`;
}

function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

describe("TokenSaver v1 benchmark (OFF vs ON)", () => {
  it.effect("measures end-to-end latency and estimated tokens separately across CI log sizes", () =>
    Effect.gen(function* () {
      const resolved = yield* Effect.promise(() => resolveHeadroomBinary());
      expect(resolved.available).toBe(true);
      if (!resolved.available) return;

      const stateDir = makeTempDir("t3-tokensaver-bench-state-");
      const dbPath = NodePath.join(makeTempDir("t3-tokensaver-bench-db-"), "t3.sqlite");
      const sqlLayer = NodeSqliteClient.layer({ filename: dbPath });
      const serviceLayer = TokenSaverService.layer({
        binaryPath: resolved.binaryPath,
        stateDir,
      }).pipe(Layer.provide(sqlLayer));

      const fixtures = [
        { name: "small-4KiB", log: makeCiLogFixture("small", 25) },
        { name: "medium-16KiB", log: makeCiLogFixture("medium", 100) },
        { name: "large-64KiB", log: makeCiLogFixture("large", 400) },
      ] as const;

      yield* Effect.gen(function* () {
        const tokenSaver = yield* TokenSaverService.TokenSaverService;

        // Warm binary resolution cache before timing
        yield* tokenSaver.getThreadStats("bench-warmup");

        const rows: Array<{
          readonly fixture: string;
          readonly bytes: number;
          readonly offLatencyMs: number;
          readonly onLatencyMs: number;
          readonly offEstTokens: number;
          readonly onHeadroomOrigTokens: number;
          readonly onHeadroomCompressedTokens: number;
          readonly savedTokens: number;
          readonly reductionPct: string;
        }> = [];

        for (let i = 0; i < fixtures.length; i += 1) {
          const fixture = fixtures[i]!;
          const checks = [
            {
              name: fixture.name,
              url: `https://github.com/t3tools/t3code/actions/runs/1/job/${i + 1}`,
              log: fixture.log,
              truncated: false,
              detail: null,
            },
          ];

          // TokenSaver OFF baseline (direct pass-through serialization)
          const t0Off = NodePerfHooks.performance.now();
          const offPayload = JSON.stringify({ checks });
          const offLatencyMs = NodePerfHooks.performance.now() - t0Off;
          expect(offPayload.length).toBeGreaterThan(0);

          // TokenSaver ON (real omp-headroom protocol-2 compress + confirm)
          const t0On = NodePerfHooks.performance.now();
          const delivered = yield* tokenSaver.compressCiLogs({
            sessionId: `bench-session-${i}`,
            callId: `bench-call-${i}`,
            checks,
          });
          const onPayload = JSON.stringify({ checks: delivered.checks });
          const onLatencyMs = NodePerfHooks.performance.now() - t0On;
          expect(onPayload.length).toBeGreaterThan(0);
          expect(delivered.confirmed).toBe(true);
          expect(delivered.candidates).toHaveLength(1);

          const candidate = delivered.candidates[0]!;
          const saved = candidate.originalTokens - candidate.compressedTokens;
          const pct = ((saved / candidate.originalTokens) * 100).toFixed(1);

          rows.push({
            fixture: fixture.name,
            bytes: Buffer.byteLength(fixture.log, "utf8"),
            offLatencyMs: Number(offLatencyMs.toFixed(3)),
            onLatencyMs: Number(onLatencyMs.toFixed(2)),
            offEstTokens: estimateTokens(fixture.log),
            onHeadroomOrigTokens: candidate.originalTokens,
            onHeadroomCompressedTokens: candidate.compressedTokens,
            savedTokens: saved,
            reductionPct: `${pct}%`,
          });

          expect(candidate.compressedTokens).toBeLessThan(candidate.originalTokens);
        }

        // Emit structured benchmark table for verification report
        yield* Effect.log(`TOKENSAVER_BENCHMARK_JSON: ${JSON.stringify(rows)}`);
      }).pipe(Effect.provide(serviceLayer));
    }),
  );
});
