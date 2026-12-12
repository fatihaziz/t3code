import { UsageReadError } from "@t3tools/contracts";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Command, Flag, GlobalFlag } from "effect/cli";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { readServerSettingsFromDisk } from "../serverSettings.ts";
import type { ImportSource } from "../usage/usageImports.ts";
import { projectLocationFlags, resolveCliAuthConfig, type CliAuthLocationFlags } from "./config.ts";

const encodeReport = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const flags = {
  ...projectLocationFlags,
  preview: Flag.Boolean("preview").pipe(
    Flag.withDescription("Report changes without writing to T3."),
    Flag.withDefault(false),
  ),
  deleteSource: Flag.Literals("delete-source", ["omp", "9router"]).pipe(
    Flag.withDescription("Remove only this source's imported history and scan positions."),
    Flag.optional,
  ),
};

const run = Effect.fn("usage.cli")(function* (
  args: CliAuthLocationFlags & { preview: boolean; deleteSource: Option.Option<ImportSource> },
  command?: ImportSource,
) {
  const remove = Option.getOrUndefined(args.deleteSource);
  const source = command ?? remove;
  if (!source || (remove && source !== remove))
    return yield* new UsageReadError({
      reason: "scanFailed",
      detail: "Specify import-omp, import-9router, or a matching --delete-source omp|9router.",
    });
  const config = yield* resolveCliAuthConfig(args, yield* GlobalFlag.LogLevel, {
    quietLogs: true,
    prepareDirectories: !args.preview,
  });
  const settings = yield* readServerSettingsFromDisk.pipe(
    Effect.provide(ManagedPolicy.layer.pipe(Layer.provideMerge(ServerConfig.layer(config)))),
  );
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const { join } = yield* Path.Path;
  const sourcePath =
    source === "omp"
      ? join(home, ".omp", "agent", "sessions")
      : join(env.APPDATA ?? join(home, "AppData", "Roaming"), "9router", "db", "data.sqlite");
  const nowMs = yield* Clock.currentTimeMillis;
  const { runUsageImport } = yield* Effect.promise(() => import("../usage/importUsage.ts"));
  const { runOmpQuotaImport } = yield* Effect.promise(() => import("../usage/ompQuotaImport.ts"));
  const execute = Effect.tryPromise({
    try: () =>
      runUsageImport(
        {
          source,
          sourcePath,
          settings,
          nowMs,
          dbPath: config.dbPath,
          stateDir: config.stateDir,
          mode: remove
            ? args.preview
              ? "preview-delete"
              : "delete"
            : args.preview
              ? "preview"
              : "apply",
        },
        runOmpQuotaImport,
      ),
    catch: () =>
      new UsageReadError({
        reason: "scanFailed",
        detail:
          "Usage import failed. Check source availability, schema and database access. No import changes committed.",
      }),
  });
  const result = yield* args.preview
    ? execute
    : execute.pipe(
        Effect.provide(
          SqlitePersistence.layerCliConfig.pipe(Layer.provide(ServerConfig.layer(config))),
        ),
      );
  yield* Console.log(yield* encodeReport(result));
});

const commandFor = (source: ImportSource) =>
  Command.make(`import-${source}`, flags).pipe(
    Command.withDescription(`Import local ${source} token history into T3.`),
    Command.withHandler((args) => run(args, source)),
  );

export const usageCommand = Command.make("usage", flags).pipe(
  Command.withDescription("Import or remove local usage history."),
  Command.withHandler((args) => run(args)),
  Command.withSubcommands([commandFor("omp"), commandFor("9router")]),
);
