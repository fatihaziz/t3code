import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerHttp from "../http.ts";
import * as KyotoRainRadio from "../kyotoRainRadio.ts";

const withServer = <A, E>(
  dirOverride: string | null | undefined,
  homeDir: string,
  run: (client: HttpClient.HttpClient) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const layerApp = Layer.mergeAll(
      KyotoRainRadio.makeLayerRoutes(dirOverride === undefined ? undefined : { dirOverride }),
      ServerHttp.layerBrowserApiCors,
      ServerHttp.layerHttpCompression,
    ).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "kyoto-radio-inv-" })),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, homeDir)),
    );
    const services = yield* Layer.build(
      HttpRouter.serve(layerApp, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(NodeCrypto.layer),
      ),
    );
    return yield* run(Context.get(services, HttpClient.HttpClient)).pipe(
      Effect.provide(NodeCrypto.layer),
    );
  });

describe("Kyoto Rain Radio invariants (INV-KR1, INV-KR2, INV-KR4)", () => {
  it.effect("INV-KR1: allowlist contains exactly 6 unique filenames immune to prototype keys", () =>
    Effect.sync(() => {
      const files = [...KyotoRainRadio.ALLOWED_KYOTO_RAIN_RADIO_TRACKS.keys()];
      expect(files).toHaveLength(6);
      expect(new Set(files).size).toBe(6);
      for (const protoKey of [
        "__proto__",
        "constructor",
        "prototype",
        "toString",
        "valueOf",
        "hasOwnProperty",
      ]) {
        expect(KyotoRainRadio.ALLOWED_KYOTO_RAIN_RADIO_TRACKS.get(protoKey)).toBeUndefined();
      }
    }),
  );

  it.effect(
    "INV-KR2: rejects adversarial encodings, separators, double encoding, and case shifts",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-inv-" });
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-home-" });
        yield* fileSystem.writeFile(
          path.join(dir, "01-cherry-blossom-koto-lofi.mp3"),
          new TextEncoder().encode("valid-audio-bytes"),
        );

        const adversarial = [
          "..%2f01-cherry-blossom-koto-lofi.mp3",
          "..%5c01-cherry-blossom-koto-lofi.mp3",
          "%252e%252e%252f01-cherry-blossom-koto-lofi.mp3",
          "%25301-cherry-blossom-koto-lofi.mp3",
          "01-cherry-blossom-koto-lofi.MP3",
          "01-CHERRY-BLOSSOM-KOTO-LOFI.mp3",
          "01-cherry-blossom-koto-lofi.mp3.",
          "01-cherry-blossom-koto-lofi.mp3%00",
          "01-cherry-blossom-koto-lofi.mp3%20",
          "01-cherry-blossom-koto-lofi.mp3.bak",
          "server.go",
          "CREDITS.md",
        ];

        yield* withServer(dir, home, (client) =>
          Effect.gen(function* () {
            for (const probe of adversarial) {
              const res = yield* client.execute(
                HttpClientRequest.get(`${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/${probe}`),
              );
              expect(res.status, probe).toBe(404);
              expect(res.headers["x-content-type-options"]).toBe("nosniff");
              const body = yield* res.text;
              expect(body).not.toContain(dir);
              expect(body).not.toContain(dir.replace(/\\/g, "/"));
            }
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("INV-KR2: rejects in-root leaf symlink pointing to another allowed track", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-inroot-" });
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-home-" });
      const realTrack = path.join(dir, "01-cherry-blossom-koto-lofi.mp3");
      const aliasTrack = path.join(dir, "02-night-of-sakura.mp3");
      yield* fileSystem.writeFile(realTrack, new TextEncoder().encode("real-track"));

      const linked = yield* fileSystem.symlink(realTrack, aliasTrack).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "PermissionDenied",
          () => Effect.succeed(false),
        ),
      );

      if (!linked) {
        return;
      }

      yield* withServer(dir, home, (client) =>
        Effect.gen(function* () {
          const res = yield* client.execute(
            HttpClientRequest.get(
              `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/02-night-of-sakura.mp3`,
            ),
          );
          expect(res.status).toBe(404);
          const catalog = (yield* (yield* client.execute(
            HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH),
          )).json) as unknown as KyotoRainRadio.KyotoRainRadioCatalog;
          expect(catalog.tracks[0]?.available).toBe(true);
          expect(catalog.tracks[1]?.available).toBe(false);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("INV-KR4: non-empty missing override stays authoritative and does not fall back", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-fb-home-" });
      const fallbackDir = path.join(
        home,
        ".gemini",
        "config",
        "plugins",
        "kyoto-rain-radio",
        "tracks",
      );
      yield* fileSystem.makeDirectory(fallbackDir, { recursive: true });
      yield* fileSystem.writeFile(
        path.join(fallbackDir, "01-cherry-blossom-koto-lofi.mp3"),
        new TextEncoder().encode("fallback-bytes"),
      );

      // Non-empty missing override MUST NOT fall back to vault or home.
      const missingOverride = path.join(home, "explicit-missing");
      yield* withServer(missingOverride, home, (client) =>
        Effect.gen(function* () {
          const catalog = (yield* (yield* client.execute(
            HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH),
          )).json) as unknown as KyotoRainRadio.KyotoRainRadioCatalog;
          expect(catalog.available).toBe(false);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "INV-KR4: rejects proxied/remote requests with 403 Forbidden on tracks and audio routes",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-remote-" });
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-remote-home-" });
        yield* fileSystem.writeFile(
          path.join(dir, "01-cherry-blossom-koto-lofi.mp3"),
          new TextEncoder().encode("local-only-bytes"),
        );

        const badHeaderSets: ReadonlyArray<Record<string, string>> = [
          { "cf-ray": "123456-SIN" },
          { forwarded: "for=203.0.113.10" },
          { "x-forwarded-for": "203.0.113.10" },
          { "x-forwarded-for": "127.0.0.1, 203.0.113.10" },
        ];

        yield* withServer(dir, home, (client) =>
          Effect.gen(function* () {
            for (const headers of badHeaderSets) {
              const tracksRes = yield* client.execute(
                HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH).pipe(
                  HttpClientRequest.setHeaders(headers),
                ),
              );
              expect(tracksRes.status).toBe(403);
              expect(tracksRes.headers["cache-control"]).toBe("private, no-store");
              expect(tracksRes.headers["x-content-type-options"]).toBe("nosniff");

              const audioRes = yield* client.execute(
                HttpClientRequest.get(
                  `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`,
                ).pipe(HttpClientRequest.setHeaders(headers)),
              );
              expect(audioRes.status).toBe(403);
            }

            // Local loopback with loopback x-forwarded-for stays allowed.
            const okRes = yield* client.execute(
              HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH).pipe(
                HttpClientRequest.setHeaders({ "x-forwarded-for": "127.0.0.1" }),
              ),
            );
            expect(okRes.status).toBe(200);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
