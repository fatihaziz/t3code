// oxlint-disable effecttsgo/node-builtin-import -- Exercise native realpath and pin reads in a temporary release directory.
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { beforeEach, vi } from "vite-plus/test";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const { getSystemLocaleMock, getUserDefaultMock, relaunchMock, readShortcutLinkMock } = vi.hoisted(
  () => ({
    getSystemLocaleMock: vi.fn(() => "en-GB"),
    getUserDefaultMock: vi.fn((_key: string) => false),
    relaunchMock: vi.fn(),
    readShortcutLinkMock: vi.fn(),
  }),
);

vi.mock("electron", () => ({
  app: {
    getSystemLocale: getSystemLocaleMock,
    isPackaged: true,
    getPath: () => "roaming",
    relaunch: relaunchMock,
  },
  shell: { readShortcutLink: readShortcutLinkMock },
  systemPreferences: {
    getUserDefault: getUserDefaultMock,
  },
}));

import * as ElectronApp from "./ElectronApp.ts";

describe("ElectronApp", () => {
  beforeEach(() => {
    getSystemLocaleMock.mockReset();
    getUserDefaultMock.mockReset();
    relaunchMock.mockReset();
    readShortcutLinkMock.mockReset();
  });

  it.effect(
    "restarts into T3_RELEASE_ROOT current or sibling release without requiring LOCALAPPDATA",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relaunch-"));
        try {
          const root = NodePath.join(tempDir, "releases");
          const executable = (slot: string) =>
            NodePath.join(root, slot, "app", "T3 Code (Beta).exe");
          const current = executable("a".repeat(40));
          const siblingCommit = "b".repeat(40);
          const siblingTarget = executable(siblingCommit);
          const siblingPin = NodePath.join(root, siblingCommit, "release.lock.json");
          const currentTarget = executable("current");
          const currentPin = NodePath.join(root, "current", "release.lock.json");

          NodeFS.mkdirSync(NodePath.dirname(siblingTarget), { recursive: true });
          NodeFS.writeFileSync(siblingTarget, "");
          NodeFS.writeFileSync(siblingPin, JSON.stringify({ commit: siblingCommit }));

          NodeFS.mkdirSync(NodePath.dirname(currentTarget), { recursive: true });
          NodeFS.writeFileSync(currentTarget, "");
          NodeFS.writeFileSync(currentPin, JSON.stringify({ commit: siblingCommit }));

          const app = yield* ElectronApp.ElectronApp;
          const restart = app
            .relaunch({ execPath: current, args: ["--lang=en-US"] })
            .pipe(
              Effect.provideService(HostProcess.Platform, "win32"),
              Effect.provideService(HostProcess.Environment, { T3_RELEASE_ROOT: root }),
              Effect.provideService(HostProcess.ExecutablePath, current),
            );

          // Restart into current\app\T3 Code (Beta).exe using current\release.lock.json
          readShortcutLinkMock.mockReturnValue({
            target: currentTarget,
            args: "--untrusted-shortcut-arg",
          });
          yield* restart;
          assert.deepEqual(relaunchMock.mock.lastCall, [
            { execPath: NodeFS.realpathSync.native(currentTarget), args: ["--lang=en-US"] },
          ]);
          assert.deepEqual(readShortcutLinkMock.mock.lastCall, [
            NodePath.join("roaming", "Microsoft/Windows/Start Menu/Programs/T3 Code.lnk"),
          ]);

          // Restart into sibling <40-hex>\app\T3 Code (Beta).exe
          readShortcutLinkMock.mockReturnValue({
            target: siblingTarget,
            args: "--untrusted-shortcut-arg",
          });
          yield* restart;
          assert.deepEqual(relaunchMock.mock.lastCall, [
            { execPath: NodeFS.realpathSync.native(siblingTarget), args: ["--lang=en-US"] },
          ]);

          // Reject mismatched commit in sibling release.lock.json, non-hex commit in
          // current\release.lock.json, target outside root, and relative target path.
          NodeFS.writeFileSync(siblingPin, JSON.stringify({ commit: "a".repeat(40) }));
          NodeFS.writeFileSync(currentPin, JSON.stringify({ commit: "not-a-40-hex-commit" }));
          for (const invalid of [
            siblingTarget,
            currentTarget,
            executable("c".repeat(40)),
            NodePath.join(tempDir, "other.exe"),
            NodePath.join("current", "app", "T3 Code (Beta).exe"),
          ]) {
            readShortcutLinkMock.mockReturnValue({ target: invalid });
            yield* restart;
            assert.deepEqual(relaunchMock.mock.lastCall, [
              { execPath: current, args: ["--lang=en-US"] },
            ]);
          }
        } finally {
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(ElectronApp.layer)),
  );

  it.effect("transitions legacy LOCALAPPDATA release executable into T3_RELEASE_ROOT current", () =>
    Effect.gen(function* () {
      const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relaunch-legacy-"));
      try {
        const localAppData = NodePath.join(tempDir, "local");
        const releaseRoot = NodePath.join(tempDir, "e-releases");
        const legacyCurrent = NodePath.join(
          localAppData,
          "t3-fork-releases",
          "current",
          "app",
          "T3 Code (Beta).exe",
        );
        const nextTarget = NodePath.join(releaseRoot, "current", "app", "T3 Code (Beta).exe");
        const nextPin = NodePath.join(releaseRoot, "current", "release.lock.json");

        NodeFS.mkdirSync(NodePath.dirname(nextTarget), { recursive: true });
        NodeFS.writeFileSync(nextTarget, "");
        NodeFS.writeFileSync(nextPin, JSON.stringify({ commit: "d".repeat(40) }));

        const app = yield* ElectronApp.ElectronApp;
        readShortcutLinkMock.mockReturnValue({
          target: nextTarget,
          args: "--untrusted-shortcut-arg",
        });
        yield* app.relaunch({ execPath: legacyCurrent, args: ["--lang=en-US"] }).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.Environment, {
            LOCALAPPDATA: localAppData,
            T3_RELEASE_ROOT: releaseRoot,
          }),
          Effect.provideService(HostProcess.ExecutablePath, legacyCurrent),
        );

        assert.deepEqual(relaunchMock.mock.lastCall, [
          { execPath: NodeFS.realpathSync.native(nextTarget), args: ["--lang=en-US"] },
        ]);
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(ElectronApp.layer)),
  );

  it("keeps the macOS region override and hour cycle in the locale tag", () => {
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_GB"), "en-GB");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-US@rg=nlzzzz", "h12"), "en-NL-u-hc-h12");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_US@rg=nlzzzz"), "en-NL");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-GB", "h23"), "en-GB-u-hc-h23");
  });
});
