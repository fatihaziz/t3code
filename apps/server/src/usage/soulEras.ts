import { SoulErasReport, UsageReadError, type SoulErasInput } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { Clock, Duration, Effect, FileSystem, Path, Schema } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { ServerConfig } from "../config.ts";

const CACHE_TTL_MS = 60_000;
const EXEC_TIMEOUT = Duration.seconds(45);
const decodeSoulErasJson = Schema.decodeUnknownEffect(Schema.fromJsonString(SoulErasReport));

interface CacheEntry {
  readonly fetchedAt: number;
  readonly report: SoulErasReport;
}

const reportCache = new Map<string, CacheEntry>();

const resolveAnalyzerBinary = Effect.fn("SoulEras.resolveAnalyzerBinary")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;

  const envBin = env.T3CODE_SOUL_ERA_BIN?.trim();
  if (envBin && (yield* fs.exists(envBin))) {
    return envBin;
  }

  const exeName = platform === "win32" ? "soul-era-analyzer.exe" : "soul-era-analyzer";
  const candidates = [
    path.join(
      "D:\\__CODING\\personal\\__my-vault\\.fatih-agentic-tools\\soul-era-analyzer\\bin",
      exeName,
    ),
  ];

  for (const candidate of candidates) {
    if (yield* fs.exists(candidate)) {
      return candidate;
    }
  }
  return exeName;
});

export const readSoulEras = Effect.fn("SoulEras.read")(function* (input: SoulErasInput) {
  const days =
    typeof input.days === "number" && Number.isFinite(input.days) && input.days >= 0
      ? Math.floor(input.days)
      : 14;
  const model = input.model?.trim() || "all";
  const { dbPath } = yield* ServerConfig;
  const key = `${dbPath}\0${days}\0${model}`;
  const nowMs = yield* Clock.currentTimeMillis;

  if (!input.forceRefresh) {
    const cached = reportCache.get(key);
    if (cached && nowMs - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.report;
    }
  }

  const bin = yield* resolveAnalyzerBinary().pipe(
    Effect.mapError(
      (cause) =>
        new UsageReadError({
          reason: "scanFailed",
          detail: "Failed to resolve soul-era-analyzer binary",
          cause,
        }),
    ),
  );

  const cliArgs = ["--days", String(days), "--model", model];
  if (input.forceRefresh) {
    cliArgs.push("--refresh-eras");
  }

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stdout = yield* spawner
    .string(
      ChildProcess.make(bin, cliArgs, {
        extendEnv: true,
        env: { T3CODE_SOUL_ERA_DB: dbPath },
      }),
    )
    .pipe(
      Effect.timeout(EXEC_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new UsageReadError({
            reason: "scanFailed",
            detail:
              cause instanceof Error
                ? `soul-era-analyzer failed: ${cause.message}`
                : "soul-era-analyzer failed",
            cause,
          }),
      ),
    );

  const report = yield* decodeSoulErasJson(stdout).pipe(
    Effect.mapError(
      (cause) =>
        new UsageReadError({
          reason: "scanFailed",
          detail: `soul-era-analyzer payload schema mismatch: ${cause.message}`,
          cause,
        }),
    ),
  );

  const finishedMs = yield* Clock.currentTimeMillis;
  reportCache.set(key, { fetchedAt: finishedMs, report });
  return report;
});
