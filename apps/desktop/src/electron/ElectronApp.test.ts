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
  it.effect(
    "restarts into the activated sibling release and ignores invalid launcher targets",
    () =>
      Effect.gen(function* () {
        const local = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relaunch-"));
        try {
          const root = NodePath.join(local, "t3-fork-releases");
          const executable = (commit: string) =>
            NodePath.join(root, commit, "app", "T3 Code (Beta).exe");
          const current = executable("a".repeat(40));
          const commit = "b".repeat(40);
          const target = executable(commit);
          const pin = NodePath.join(root, commit, "release.lock.json");
          NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
          NodeFS.writeFileSync(target, "");
          NodeFS.writeFileSync(pin, JSON.stringify({ commit }));
          const app = yield* ElectronApp.ElectronApp;
          const restart = app
            .relaunch({ execPath: current, args: ["--lang=en-US"] })
            .pipe(
              Effect.provideService(HostProcess.Platform, "win32"),
              Effect.provideService(HostProcess.Environment, { LOCALAPPDATA: local }),
              Effect.provideService(HostProcess.ExecutablePath, current),
            );
          readShortcutLinkMock.mockReturnValue({ target, args: "--untrusted-shortcut-arg" });
          yield* restart;
          assert.deepEqual(relaunchMock.mock.lastCall, [
            { execPath: NodeFS.realpathSync.native(target), args: ["--lang=en-US"] },
          ]);
          assert.deepEqual(readShortcutLinkMock.mock.lastCall, [
            NodePath.join("roaming", "Microsoft/Windows/Start Menu/Programs/T3 Code.lnk"),
          ]);
          NodeFS.writeFileSync(pin, JSON.stringify({ commit: "a".repeat(40) }));
          for (const invalid of [
            target,
            executable("c".repeat(40)),
            NodePath.join(local, "other.exe"),
          ]) {
            readShortcutLinkMock.mockReturnValue({ target: invalid });
            yield* restart;
            assert.deepEqual(relaunchMock.mock.lastCall, [
              { execPath: current, args: ["--lang=en-US"] },
            ]);
          }
        } finally {
          NodeFS.rmSync(local, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(ElectronApp.layer)),
  );
  beforeEach(() => {
    getSystemLocaleMock.mockReset();
    getUserDefaultMock.mockReset();
  });

  it("keeps the macOS region override and hour cycle in the locale tag", () => {
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_GB"), "en-GB");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-US@rg=nlzzzz", "h12"), "en-NL-u-hc-h12");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_US@rg=nlzzzz"), "en-NL");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-GB", "h23"), "en-GB-u-hc-h23");
  });
});
