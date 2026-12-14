import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type OrchestrationV2ThreadProjection, ProjectId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorktreeDependencies from "./WorktreeDependencies.ts";

const threadId = ThreadId.make("thread:worktree-deps");
const projectId = ProjectId.make("project:worktree-deps");

interface ThreadOverrides {
  readonly worktreePath?: string | null;
  readonly runtimeMode?: OrchestrationV2ThreadProjection["thread"]["runtimeMode"];
  readonly interactionMode?: OrchestrationV2ThreadProjection["thread"]["interactionMode"];
  readonly linkOrigin?: OrchestrationV2ThreadProjection["thread"]["linkOrigin"];
}

const makeProjection = (worktreePath: string | null, overrides: ThreadOverrides = {}) =>
  ({
    thread: {
      id: threadId,
      projectId,
      title: "Dependency thread",
      runtimeMode: overrides.runtimeMode ?? "full-access",
      interactionMode: overrides.interactionMode ?? "default",
      branch: "feature/deps",
      worktreePath,
      archivedAt: null,
      deletedAt: null,
      ...(overrides.linkOrigin === undefined ? {} : { linkOrigin: overrides.linkOrigin }),
    },
    runs: [],
  }) as unknown as OrchestrationV2ThreadProjection;

interface RunnerCall {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | undefined;
}

const output = (
  overrides: Partial<ProcessRunner.ProcessRunOutput> = {},
): ProcessRunner.ProcessRunOutput => ({
  stdout: "",
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
  ...overrides,
});

const withHarness = <A, E>(
  options: {
    readonly worktreePath: string | null;
    readonly overrides?: ThreadOverrides;
    readonly run?: (
      input: ProcessRunner.ProcessRunInput,
    ) => Effect.Effect<ProcessRunner.ProcessRunOutput>;
    readonly gitStatus?: string;
    readonly gitStatusExitCode?: number;
    readonly gitStatusTruncated?: boolean;
    readonly env?: NodeJS.ProcessEnv;
  },
  use: (context: {
    readonly fs: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly calls: Array<RunnerCall>;
    readonly service: WorktreeDependencies.WorktreeDependencies["Service"];
  }) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const calls: Array<RunnerCall> = [];
      const run = (input: ProcessRunner.ProcessRunInput) =>
        Effect.suspend(() => {
          calls.push({
            command: input.command,
            args: input.args,
            cwd: input.cwd,
          });
          return options.run === undefined ? Effect.succeed(output()) : options.run(input);
        });
      const statusOutput = {
        exitCode: ChildProcessSpawner.ExitCode(options.gitStatusExitCode ?? 0),
        stdout: options.gitStatus ?? "",
        stderr:
          options.gitStatusExitCode === undefined || options.gitStatusExitCode === 0
            ? ""
            : "fatal: not a git repository",
        stdoutTruncated: options.gitStatusTruncated ?? false,
        stderrTruncated: false,
      };
      const gitLayer = Layer.succeed(
        GitVcsDriver.GitVcsDriver,
        GitVcsDriver.GitVcsDriver.of({
          execute: () => Effect.succeed(statusOutput),
        } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
      );
      const envLayer = Layer.succeed(HostProcess.Environment, options.env ?? process.env);
      const baseLayer = Layer.mergeAll(
        envLayer,
        Layer.succeed(ProcessRunner.ProcessRunner, ProcessRunner.ProcessRunner.of({ run })),
        gitLayer,
        Layer.succeed(
          ThreadManagementService.ThreadManagementService,
          ThreadManagementService.ThreadManagementService.of({
            getThreadRecords: () =>
              Effect.succeed(makeProjection(options.worktreePath, options.overrides ?? {})),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
        ),
        ServerSettings.layerTest(),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-worktree-deps-state-" }),
      );
      const serviceLayer = Layer.effect(
        WorktreeDependencies.WorktreeDependencies,
        WorktreeDependencies.make,
      ).pipe(Layer.provide(baseLayer));
      return yield* Effect.gen(function* () {
        const service = yield* WorktreeDependencies.WorktreeDependencies;
        return yield* use({ fs, path, calls, service });
      }).pipe(Effect.provide(serviceLayer));
    }),
  );

const writeJson = (fs: FileSystem.FileSystem, path: Path.Path, file: string, value: unknown) =>
  fs.writeFileString(file, `${JSON.stringify(value, null, 2)}\n`);

const installFixture = (fs: FileSystem.FileSystem, path: Path.Path) =>
  Effect.gen(function* () {
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-worktree-deps-fixture-" }),
    );
    const worktree = path.join(root, "worktree");
    yield* fs.makeDirectory(path.join(worktree, "packages", "app"), { recursive: true });
    yield* writeJson(fs, path, path.join(worktree, "package.json"), {
      name: "root",
      private: true,
      packageManager: "pnpm@12.26.0",
      dependencies: { foo: "1.0.0" },
    });
    yield* fs.writeFileString(path.join(worktree, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    yield* writeJson(fs, path, path.join(worktree, "packages", "app", "package.json"), {
      name: "app",
      dependencies: { bar: "1.0.0" },
    });
    yield* fs.makeDirectory(path.join(worktree, "node_modules", "foo"), { recursive: true });
    yield* fs.makeDirectory(path.join(worktree, "packages", "app", "node_modules", "bar"), {
      recursive: true,
    });
    return { root, worktree };
  });

it.live("installs with frozen lock and reuses matching inputs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fixture = yield* installFixture(fs, path);
    yield* withHarness(
      {
        worktreePath: fixture.worktree,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "LOCALAPPDATA"),
        ),
        run: () => Effect.succeed(output({ stdout: "installed" })),
      },
      ({ service, calls }) =>
        Effect.gen(function* () {
          const first = yield* service.installForThread(threadId);
          assert.equal(first.status, "installed");
          assert.equal(first.manager, "pnpm");
          assert.equal(first.frozenLock, true);
          assert.equal(first.cacheRoute, "direct");
          assert.equal(calls.length, 1);
          assert.deepEqual(calls[0]?.args, ["install", "--frozen-lockfile"]);
          assert.equal(calls[0]?.cwd, fixture.worktree);

          const second = yield* service.installForThread(threadId);
          assert.equal(second.status, "reused");
          assert.equal(calls.length, 1);
        }),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live("uses installed pkg-route for cache routing when available", () =>
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "win32") return;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fixture = yield* installFixture(fs, path);
    const localAppData = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pkg-route-" });
    const pkgRoute = path.join(localAppData, "pkg-route", "pkg-route.exe");
    yield* fs.makeDirectory(path.dirname(pkgRoute), { recursive: true });
    yield* fs.writeFileString(pkgRoute, "stub");
    yield* withHarness(
      {
        worktreePath: fixture.worktree,
        env: { ...process.env, LOCALAPPDATA: localAppData },
        run: () => Effect.succeed(output({ stdout: "installed" })),
      },
      ({ service, calls }) =>
        Effect.gen(function* () {
          const result = yield* service.installForThread(threadId);
          assert.equal(result.status, "installed");
          assert.equal(result.cacheRoute, "pkg-route");
          assert.equal(calls[0]?.command, pkgRoute);
          assert.deepEqual(calls[0]?.args, ["run", "pnpm", "install", "--frozen-lockfile"]);
        }),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live("preserves manager precedence and frozen lock flags without invalidating reuse", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-manager-precedence-" }),
    );
    const cases = [
      {
        name: "package-manager-over-lock",
        files: {
          "package.json": { packageManager: "bun@1.4.0", dependencies: { a: "1" } },
          "pnpm-lock.yaml": "x\n",
        },
        expected: { manager: "bun", args: ["install"], frozen: false },
      },
      {
        name: "bun-lock-before-pnpm",
        files: {
          "package.json": { dependencies: { a: "1" } },
          "bun.lock": "x\n",
          "pnpm-lock.yaml": "x\n",
        },
        expected: { manager: "bun", args: ["install", "--frozen-lockfile"], frozen: true },
      },
      {
        name: "pnpm-lock",
        files: { "package.json": { dependencies: { a: "1" } }, "pnpm-lock.yaml": "x\n" },
        expected: { manager: "pnpm", args: ["install", "--frozen-lockfile"], frozen: true },
      },
      {
        name: "yarn-lock",
        files: { "package.json": { dependencies: { a: "1" } }, "yarn.lock": "x\n" },
        expected: { manager: "yarn", args: ["install", "--frozen-lockfile"], frozen: true },
      },
      {
        name: "yarn-berry",
        files: {
          "package.json": { packageManager: "yarn@4.0.0", dependencies: { a: "1" } },
          "yarn.lock": "x\n",
        },
        expected: { manager: "yarn", args: ["install", "--immutable"], frozen: true },
      },
      {
        name: "npm-lock",
        files: { "package.json": { dependencies: { a: "1" } }, "package-lock.json": "{}\n" },
        expected: { manager: "npm", args: ["ci"], frozen: true },
      },
      {
        name: "fresh-bun",
        files: { "package.json": { dependencies: { a: "1" } } },
        expected: { manager: "bun", args: ["install"], frozen: false },
      },
    ] as const;
    for (const testCase of cases) {
      const worktree = path.join(root, testCase.name);
      yield* fs.makeDirectory(path.join(worktree, "node_modules", "a"), { recursive: true });
      for (const [relative, content] of Object.entries(testCase.files)) {
        const file = path.join(worktree, relative);
        if (typeof content === "string") yield* fs.writeFileString(file, content);
        else yield* writeJson(fs, path, file, content);
      }
      yield* withHarness(
        {
          worktreePath: worktree,
          env: Object.fromEntries(
            Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "LOCALAPPDATA"),
          ),
          run: () => Effect.succeed(output()),
        },
        ({ service, calls }) =>
          Effect.gen(function* () {
            const result = yield* service.installForThread(threadId);
            assert.equal(result.status, "installed", testCase.name);
            assert.equal(result.manager, testCase.expected.manager, testCase.name);
            assert.equal(result.frozenLock, testCase.expected.frozen, testCase.name);
            assert.deepEqual(calls[0]?.args, testCase.expected.args, testCase.name);
          }),
      );
    }
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live(
  "invalidates on manifest, lockfile, patches, manager and retries missing modules or failures",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* installFixture(fs, path);
      let failNext = false;
      yield* withHarness(
        {
          worktreePath: fixture.worktree,
          env: Object.fromEntries(
            Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "LOCALAPPDATA"),
          ),
          run: () =>
            failNext
              ? Effect.succeed(output({ code: ChildProcessSpawner.ExitCode(1), stderr: "boom" }))
              : Effect.succeed(output()),
        },
        ({ service, calls }) =>
          Effect.gen(function* () {
            assert.equal((yield* service.installForThread(threadId)).status, "installed");
            assert.equal(calls.length, 1);
            assert.equal((yield* service.installForThread(threadId)).status, "reused");

            yield* fs.writeFileString(
              path.join(fixture.worktree, "packages", "app", "package.json"),
              `${JSON.stringify({ name: "app", dependencies: { bar: "2.0.0" } })}\n`,
            );
            assert.equal((yield* service.installForThread(threadId)).status, "installed");
            assert.equal(calls.length, 2);

            yield* fs.writeFileString(path.join(fixture.worktree, "pnpm-lock.yaml"), "v2\n");
            assert.equal((yield* service.installForThread(threadId)).status, "installed");
            assert.equal(calls.length, 3);

            yield* fs.makeDirectory(path.join(fixture.worktree, "patches"));
            yield* fs.writeFileString(
              path.join(fixture.worktree, "patches", "foo.patch"),
              "diff\n",
            );
            assert.equal((yield* service.installForThread(threadId)).status, "installed");
            assert.equal(calls.length, 4);

            yield* fs.remove(path.join(fixture.worktree, "node_modules", "foo"), {
              recursive: true,
              force: true,
            });
            assert.equal((yield* service.installForThread(threadId)).status, "installed");
            assert.equal(calls.length, 5);
            yield* fs.makeDirectory(path.join(fixture.worktree, "node_modules", "foo"), {
              recursive: true,
            });
            yield* fs.writeFileString(path.join(fixture.worktree, "pnpm-lock.yaml"), "v3\n");

            failNext = true;
            const failed = yield* service.installForThread(threadId);
            assert.equal(failed.status, "failed");
            assert.equal(failed.exitCode, 1);
            assert.include(failed.outputTail ?? "", "boom");
            assert.equal(calls.length, 6);
            failNext = false;
            assert.equal((yield* service.installForThread(threadId)).status, "installed");
            assert.equal(calls.length, 7);
          }),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live("coalesces concurrent installs per checkout into one process run", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fixture = yield* installFixture(fs, path);
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    yield* withHarness(
      {
        worktreePath: fixture.worktree,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "LOCALAPPDATA"),
        ),
        run: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(output()),
          ),
      },
      ({ service, calls }) =>
        Effect.gen(function* () {
          const first = yield* Effect.forkChild(service.installForThread(threadId));
          yield* Deferred.await(started);
          const second = yield* Effect.forkChild(service.installForThread(threadId));
          yield* Deferred.succeed(release, undefined);
          const [a, b] = yield* Effect.all([Fiber.await(first), Fiber.await(second)], {
            concurrency: "unbounded",
          });
          assert.isTrue(Exit.isSuccess(a));
          assert.isTrue(Exit.isSuccess(b));
          const statuses = [a, b]
            .map((exit) => (Exit.isSuccess(exit) ? exit.value.status : "failed"))
            .sort();
          assert.deepEqual(statuses, ["installed", "reused"]);
          assert.equal(calls.length, 1);
        }),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live(
  "refuses below Full access, fenced links, and threads without a worktree before running code",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* installFixture(fs, path);
      const cases: ReadonlyArray<ThreadOverrides> = [
        { runtimeMode: "approval-required", interactionMode: "default" },
        { runtimeMode: "auto", interactionMode: "default" },
        { runtimeMode: "full-access", interactionMode: "plan" },
        {
          runtimeMode: "full-access",
          interactionMode: "default",
          linkOrigin: {
            sessionId: "session:link",
            label: "Linked client",
            access: "read-only",
          },
        },
      ];
      for (const overrides of cases) {
        yield* withHarness(
          {
            worktreePath: fixture.worktree,
            overrides,
            run: () => Effect.die("must not run"),
          },
          ({ service, calls }) =>
            Effect.gen(function* () {
              const error = yield* Effect.flip(service.installForThread(threadId));
              assert.equal(error.code, "capability_denied");
              assert.equal(calls.length, 0);
            }),
        );
      }
      yield* withHarness(
        { worktreePath: null, run: () => Effect.die("must not run") },
        ({ service, calls }) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(service.installForThread(threadId));
            assert.equal(error.code, "invalid_request");
            assert.equal(calls.length, 0);
          }),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live("reviews generated artifacts after preservation checks and never deletes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-artifacts-" }));
    const worktree = path.join(root, "worktree");
    yield* fs.makeDirectory(path.join(worktree, "node_modules", "pkg"), { recursive: true });
    yield* fs.makeDirectory(path.join(worktree, "dist"), { recursive: true });
    yield* fs.makeDirectory(path.join(worktree, "packages", "app", "build"), { recursive: true });
    yield* writeJson(fs, path, path.join(worktree, "package.json"), { name: "root" });
    yield* writeJson(fs, path, path.join(worktree, "packages", "app", "package.json"), {
      name: "app",
    });

    yield* withHarness(
      {
        worktreePath: worktree,
        gitStatus: "?? node_modules/\0?? dist/\0",
      },
      ({ service }) =>
        Effect.gen(function* () {
          const result = yield* service.reviewArtifactsForThread(threadId);
          assert.isTrue(result.attached);
          assert.deepEqual(
            result.artifacts.map((artifact) => `${artifact.kind}:${artifact.path}`),
            ["build:dist", "dependencies:node_modules", "build:packages/app/build"],
          );
          assert.equal(result.workPreservation.checked, true);
          assert.equal(result.workPreservation.preserved, true);
          assert.equal(result.reviewOffered, true);
          assert.include(result.note, "nothing was deleted");
          assert.isTrue(yield* fs.exists(path.join(worktree, "node_modules")));
          assert.isTrue(yield* fs.exists(path.join(worktree, "dist")));
        }),
    );

    yield* withHarness(
      {
        worktreePath: worktree,
        gitStatus: " M src/app.ts\0?? notes.txt\0",
      },
      ({ service }) =>
        Effect.gen(function* () {
          const result = yield* service.reviewArtifactsForThread(threadId);
          assert.equal(result.workPreservation.checked, true);
          assert.equal(result.workPreservation.preserved, false);
          assert.include(result.workPreservation.reasons.join(" "), "src/app.ts");
          assert.include(result.workPreservation.reasons.join(" "), "notes.txt");
          assert.include(result.note, "nothing was deleted");
        }),
    );

    yield* withHarness(
      {
        worktreePath: worktree,
        gitStatusTruncated: true,
      },
      ({ service }) =>
        Effect.gen(function* () {
          const result = yield* service.reviewArtifactsForThread(threadId);
          assert.equal(result.workPreservation.checked, false);
          assert.equal(result.workPreservation.preserved, false);
        }),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.live("resolves the physical worktree path before installing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fixture = yield* installFixture(fs, path);
    const aliased = path.join(fixture.root, "worktree", "..", "worktree");
    yield* withHarness(
      {
        worktreePath: aliased,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "LOCALAPPDATA"),
        ),
        run: () => Effect.succeed(output()),
      },
      ({ service, calls }) =>
        Effect.gen(function* () {
          const result = yield* service.installForThread(threadId);
          assert.equal(result.status, "installed");
          assert.equal(result.worktreePath, fixture.worktree);
          assert.equal(calls[0]?.cwd, fixture.worktree);
        }),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);
