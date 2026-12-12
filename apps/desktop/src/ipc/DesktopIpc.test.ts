import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "./DesktopIpc.ts";
import { configure as configureGuestHost } from "./methods/guestHosts.ts";
import { DesktopGuestHosts, ownsGuestPort } from "../app/DesktopGuestHosts.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";

it.effect(
  "limits guest host setup to the installed local owner and validates the dedicated listener PID",
  () =>
    Effect.gen(function* () {
      const configure = vi.fn(() =>
        Effect.succeed({ configured: false, hostname: null, port: null, hosts: [] }),
      );
      const input = { hostname: "one.example.test" };
      const invoke = (url: string, raw: unknown = input) =>
        configureGuestHost.handler(raw, { sender: { id: 1 }, senderFrame: { url } }).pipe(
          Effect.provide(
            Layer.mergeAll(
              DesktopEnvironment.layer({
                dirname: "/repo/apps/desktop/src",
                homeDirectory: "/home/test",
                platform: "win32",
                processArch: "x64",
                appVersion: "1.2.3",
                appPath: "/repo",
                isPackaged: true,
                resourcesPath: "/resources",
                runningUnderArm64Translation: false,
              }).pipe(
                Layer.provide(
                  Layer.mergeAll(
                    NodeServices.layer,
                    DesktopConfig.layerTest({
                      T3CODE_HOME: "/home/test",
                      T3CODE_MODE: "desktop",
                    }),
                  ),
                ),
              ),
              Layer.mock(DesktopGuestHosts, { configure }),
            ),
          ),
        );
      for (const url of [
        "https://one.example.test/guest",
        "t3code://app/guest",
        "t3code-dev://app/",
      ]) {
        assert.isTrue(yield* Effect.isFailure(invoke(url)));
      }
      assert.isTrue(
        yield* Effect.isFailure(invoke("t3code://app/settings/access", { apiToken: "synthetic" })),
      );
      assert.equal(configure.mock.calls.length, 0);
      yield* invoke("t3code://app/settings/access");
      assert.equal(configure.mock.calls.length, 1);
      const sockets =
        "  TCP    127.0.0.1:5100  0.0.0.0:0  LISTENING  721\n  TCP    0.0.0.0:5101  0.0.0.0:0  LISTENING  721";
      assert.isTrue(ownsGuestPort(sockets, 5100, 721));
      assert.isFalse(ownsGuestPort(sockets, 5101, 721));
      assert.isFalse(ownsGuestPort(sockets, 5100, 722));
    }),
);

it.effect("answers only the main window's top frame", () =>
  Effect.gen(function* () {
    const mainFrame = {};
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: (channel) => void sync.delete(channel),
          on: (channel, listener) => void sync.set(channel, listener),
        }).pipe(
          Layer.provide(
            Layer.mock(ElectronWindow.ElectronWindow, {
              main: Effect.succeedSome({
                webContents: { id: 1, mainFrame },
              } as unknown as Electron.BrowserWindow),
            }),
          ),
        ),
      ),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "token",
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("secret"),
      }),
    );
    yield* ipc.handleSync({ channel: "token-sync", handler: () => Effect.succeed("secret") });

    const senders = {
      app: { sender: { id: 1 }, senderFrame: mainFrame },
      appSubframe: { sender: { id: 1 }, senderFrame: {} },
      previewGuest: { sender: { id: 2 }, senderFrame: {} },
    };
    const results: Record<string, unknown> = {};
    for (const [name, sender] of Object.entries(senders)) {
      const event = { ...sender, returnValue: "unset" as unknown };
      sync.get("token-sync")!(event);
      results[name] = [
        yield* Effect.promise(() =>
          Promise.resolve(invoke.get("token")!(sender, undefined)).catch(() => "rejected"),
        ),
        event.returnValue,
      ];
    }
    assert.deepEqual(results, {
      app: ["secret", "secret"],
      appSubframe: ["rejected", undefined],
      previewGuest: ["rejected", undefined],
    });
  }),
);
