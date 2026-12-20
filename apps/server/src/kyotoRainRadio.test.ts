import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ConfigProvider from "effect/ConfigProvider";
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

import * as ServerConfig from "./config.ts";
import * as ServerHttp from "./http.ts";
import * as KyotoRainRadio from "./kyotoRainRadio.ts";

const FIXTURE_BYTES = "0123456789abcdef";

const populateAllTracks = (dir: string, content: string | Uint8Array = FIXTURE_BYTES) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    for (const track of [
      ...KyotoRainRadio.KYOTO_RAIN_RADIO_MUSIC_TRACKS,
      KyotoRainRadio.KYOTO_RAIN_RADIO_RAIN_TRACK,
    ]) {
      yield* fileSystem.writeFile(path.join(dir, track.file), bytes);
    }
  });

const withRadioServer = <A, E>(
  options: KyotoRainRadio.KyotoRainRadioRouteOptions | undefined,
  homeDir: string,
  run: (client: HttpClient.HttpClient) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const layerApp = Layer.mergeAll(
      KyotoRainRadio.makeLayerRoutes(options),
      ServerHttp.layerBrowserApiCors,
      ServerHttp.layerHttpCompression,
    ).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "kyoto-radio-test-" })),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, homeDir)),
    );
    const services = yield* Layer.build(
      HttpRouter.serve(layerApp, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(NodeCrypto.layer),
      ),
    );
    const client = Context.get(services, HttpClient.HttpClient);
    return yield* run(client).pipe(Effect.provide(NodeCrypto.layer));
  });

const canCreateSymlink = (target: string, linkPath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.symlink(target, linkPath).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason._tag === "PermissionDenied",
        () => Effect.succeed(false),
      ),
    );
  });

describe("Kyoto Rain Radio HTTP routes", () => {
  it.effect(
    "allows the packaged renderer to read the catalog even when Electron strips Origin",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-kyoto-cors-" });
        yield* populateAllTracks(dir);
        yield* withRadioServer({ dirOverride: dir }, dir, (client) =>
          Effect.gen(function* () {
            const url = KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH;
            for (const origin of [undefined, "t3code://app", "https://example.org"]) {
              const request = HttpClientRequest.get(url);
              const response = yield* client.execute(
                origin ? HttpClientRequest.setHeader(request, "origin", origin) : request,
              );
              expect(response.status).toBe(200);
              expect(response.headers["access-control-allow-origin"]).toBe(
                origin === "https://example.org" ? undefined : "t3code://app",
              );
              expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
              yield* response.text;
            }
            const preflight = yield* client.execute(
              HttpClientRequest.options(url).pipe(
                HttpClientRequest.setHeader("access-control-request-method", "GET"),
                HttpClientRequest.setHeader("access-control-request-headers", "traceparent"),
              ),
            );
            expect(preflight.status).toBe(204);
            expect(preflight.headers["access-control-allow-origin"]).toBe("t3code://app");
            expect(preflight.headers["access-control-allow-headers"]).toContain("traceparent");
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("serves full catalog without leaking host filesystem paths", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-radio-" });
      const emptyHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-home-" });
      yield* populateAllTracks(dir);

      yield* withRadioServer({ dirOverride: dir }, emptyHome, (client) =>
        Effect.gen(function* () {
          const response = yield* client.execute(
            HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH),
          );
          expect(response.status).toBe(200);
          expect(response.headers["content-type"]).toContain("application/json");
          expect(response.headers["cache-control"]).toBe("private, no-store");
          expect(response.headers["x-content-type-options"]).toBe("nosniff");
          const raw = yield* response.text;
          expect(raw).not.toContain(dir);
          expect(raw).not.toContain(dir.replace(/\\/g, "/"));

          const body = JSON.parse(raw) as KyotoRainRadio.KyotoRainRadioCatalog;
          expect(body.available).toBe(true);
          expect(body.tracks).toHaveLength(5);
          for (const track of body.tracks) {
            expect(track.available).toBe(true);
            expect(track.size).toBe(FIXTURE_BYTES.length);
            expect(track.mime).toBe("audio/mpeg");
            expect(track.url).toBe(`${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/${track.file}`);
          }
          expect(body.tracks[0]?.short).toBe("Cherry Blossom Koto");
          expect(body.rain.available).toBe(true);
          expect(body.rain.mime).toBe("audio/ogg");
          expect(body.rain.size).toBe(FIXTURE_BYTES.length);
          expect(body.rain.short).toBe("Chishakuin Rain");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("marks missing individual tracks unavailable while keeping others playable", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-partial-" });
      const emptyHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-home-" });
      yield* fileSystem.writeFile(
        path.join(dir, "01-cherry-blossom-koto-lofi.mp3"),
        new TextEncoder().encode(FIXTURE_BYTES),
      );

      yield* withRadioServer({ dirOverride: dir }, emptyHome, (client) =>
        Effect.gen(function* () {
          const response = yield* client.execute(
            HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH),
          );
          expect(response.status).toBe(200);
          const body = (yield* response.json) as unknown as KyotoRainRadio.KyotoRainRadioCatalog;
          expect(body.available).toBe(true);
          expect(body.tracks[0]?.available).toBe(true);
          expect(body.tracks[1]?.available).toBe(false);
          expect(body.tracks[1]?.size).toBe(0);
          expect(body.rain.available).toBe(false);
          expect(body.rain.size).toBe(0);

          const missing = yield* client.execute(
            HttpClientRequest.get(
              `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/02-night-of-sakura.mp3`,
            ),
          );
          expect(missing.status).toBe(404);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "uses the matched rain mix for catalog size and seeking without adding a public URL",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-kyoto-mix-" });
        yield* populateAllTracks(dir);
        yield* fs.writeFileString(path.join(dir, "rain-chishakuin-t3.ogg"), "mixed");
        yield* withRadioServer({ dirOverride: dir }, dir, (client) =>
          Effect.gen(function* () {
            const res = yield* client.execute(
              HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH),
            );
            const catalog = JSON.parse(yield* res.text) as KyotoRainRadio.KyotoRainRadioCatalog;
            expect(catalog.rain.size).toBe(5);
            expect(catalog.rain.file).toBe(KyotoRainRadio.KYOTO_RAIN_RADIO_RAIN_TRACK.file);
            const range = yield* client.execute(
              HttpClientRequest.get(catalog.rain.url, { headers: { range: "bytes=0-2" } }),
            );
            expect(range.status).toBe(206);
            expect(yield* range.text).toBe("mix");
            const other = yield* client.execute(
              HttpClientRequest.get(
                `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/rain-chishakuin-t3.ogg`,
              ),
            );
            expect(other.status).toBe(404);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("serves full MP3 and OGG GET responses uncompressed with security headers", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-get-" });
      const emptyHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-home-" });
      const largePayload = "a".repeat(2048);
      yield* populateAllTracks(dir, largePayload);

      yield* withRadioServer({ dirOverride: dir }, emptyHome, (client) =>
        Effect.gen(function* () {
          const mp3 = yield* client.execute(
            HttpClientRequest.get(
              `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`,
              { headers: { "accept-encoding": "gzip" } },
            ),
          );
          expect(mp3.status).toBe(200);
          expect(mp3.headers["content-type"]).toBe("audio/mpeg");
          expect(mp3.headers["accept-ranges"]).toBe("bytes");
          expect(mp3.headers["content-length"]).toBe(String(largePayload.length));
          expect(mp3.headers["cache-control"]).toBe("private, no-store");
          expect(mp3.headers["x-content-type-options"]).toBe("nosniff");
          expect(mp3.headers["content-encoding"]).toBeUndefined();
          expect(yield* mp3.text).toBe(largePayload);

          const ogg = yield* client.execute(
            HttpClientRequest.get(
              `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/rain-chishakuin-temple-kyoto.ogg`,
              { headers: { "accept-encoding": "gzip" } },
            ),
          );
          expect(ogg.status).toBe(200);
          expect(ogg.headers["content-type"]).toBe("audio/ogg");
          expect(ogg.headers["content-encoding"]).toBeUndefined();
          expect(yield* ogg.text).toBe(largePayload);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("handles byte-range seeking, unsatisfiable, invalid, If-Range, and HEAD", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-range-" });
      const emptyHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-home-" });
      yield* populateAllTracks(dir, FIXTURE_BYTES);
      const url = `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`;

      yield* withRadioServer({ dirOverride: dir }, emptyHome, (client) =>
        Effect.gen(function* () {
          const bounded = yield* client.execute(
            HttpClientRequest.get(url, { headers: { range: "bytes=2-5" } }),
          );
          expect(bounded.status).toBe(206);
          expect(bounded.headers["content-range"]).toBe("bytes 2-5/16");
          expect(bounded.headers["content-length"]).toBe("4");
          expect(yield* bounded.text).toBe("2345");

          const openEnded = yield* client.execute(
            HttpClientRequest.get(url, { headers: { range: "bytes=12-" } }),
          );
          expect(openEnded.status).toBe(206);
          expect(openEnded.headers["content-range"]).toBe("bytes 12-15/16");
          expect(yield* openEnded.text).toBe("cdef");

          const suffix = yield* client.execute(
            HttpClientRequest.get(url, { headers: { range: "bytes=-4" } }),
          );
          expect(suffix.status).toBe(206);
          expect(suffix.headers["content-range"]).toBe("bytes 12-15/16");
          expect(yield* suffix.text).toBe("cdef");

          const bigSuffix = yield* client.execute(
            HttpClientRequest.get(url, { headers: { range: "bytes=-999" } }),
          );
          expect(bigSuffix.status).toBe(206);
          expect(bigSuffix.headers["content-range"]).toBe("bytes 0-15/16");
          expect(yield* bigSuffix.text).toBe(FIXTURE_BYTES);

          const clamped = yield* client.execute(
            HttpClientRequest.get(url, { headers: { range: "bytes=14-999" } }),
          );
          expect(clamped.status).toBe(206);
          expect(clamped.headers["content-range"]).toBe("bytes 14-15/16");
          expect(yield* clamped.text).toBe("ef");

          for (const bad of ["bytes=16-", "bytes=999-", "bytes=-0"]) {
            const unsatisfiable = yield* client.execute(
              HttpClientRequest.get(url, { headers: { range: bad } }),
            );
            expect(unsatisfiable.status).toBe(416);
            expect(unsatisfiable.headers["content-range"]).toBe("bytes */16");
            expect(yield* unsatisfiable.text).toBe("");
          }

          for (const ignored of [
            "bytes=8-2",
            "bytes=-",
            "bytes=bad",
            "items=0-1",
            "bytes=0-1,4-5",
          ]) {
            const full = yield* client.execute(
              HttpClientRequest.get(url, { headers: { range: ignored } }),
            );
            expect(full.status).toBe(200);
            expect(yield* full.text).toBe(FIXTURE_BYTES);
          }

          const withIfRange = yield* client.execute(
            HttpClientRequest.get(url, {
              headers: { range: "bytes=0-3", "if-range": '"stale-etag"' },
            }),
          );
          expect(withIfRange.status).toBe(200);
          expect(yield* withIfRange.text).toBe(FIXTURE_BYTES);

          const head = yield* client.execute(
            HttpClientRequest.make("HEAD")(url, { headers: { range: "bytes=0-3" } }),
          );
          expect(head.status).toBe(200);
          expect(head.headers["accept-ranges"]).toBe("bytes");
          expect(head.headers["content-type"]).toBe("audio/mpeg");
          expect(head.headers["content-length"]).toBe("16");
          expect(yield* head.text).toBe("");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects unknown filenames, traversal, null bytes, and malformed encoding", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-sec-" });
      const emptyHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-home-" });
      yield* populateAllTracks(dir);

      const probes = [
        "unknown.mp3",
        "../01-cherry-blossom-koto-lofi.mp3",
        "%2e%2e%2fpackage.json",
        "01-cherry-blossom-koto-lofi.mp3%00.txt",
        "sub/01-cherry-blossom-koto-lofi.mp3",
        "%E0%A4%A",
        "__proto__",
        "constructor",
        "toString",
        "hasOwnProperty",
      ];

      yield* withRadioServer({ dirOverride: dir }, emptyHome, (client) =>
        Effect.gen(function* () {
          for (const probe of probes) {
            const response = yield* client.execute(
              HttpClientRequest.get(`${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/${probe}`),
            );
            expect(response.status, probe).toBe(404);
          }
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects symlinked audio files while supporting a symlinked tracks directory", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const realDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-real-" });
      const outsideDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-out-" });
      const linkParent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-link-" });
      const emptyHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-home-" });

      yield* populateAllTracks(realDir);
      const secretFile = path.join(outsideDir, "secret.mp3");
      yield* fileSystem.writeFile(secretFile, new TextEncoder().encode("TOP_SECRET"));

      const symlinkLeaf = path.join(realDir, "02-night-of-sakura.mp3");
      yield* fileSystem.remove(symlinkLeaf);
      const fileLinkOk = yield* canCreateSymlink(secretFile, symlinkLeaf);

      const dirLink = path.join(linkParent, "tracks-link");
      const dirLinkOk = yield* canCreateSymlink(realDir, dirLink);

      if (fileLinkOk) {
        yield* withRadioServer({ dirOverride: realDir }, emptyHome, (client) =>
          Effect.gen(function* () {
            const catalogRes = yield* client.execute(
              HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH),
            );
            const catalog =
              (yield* catalogRes.json) as unknown as KyotoRainRadio.KyotoRainRadioCatalog;
            expect(catalog.tracks[0]?.available).toBe(true);
            expect(catalog.tracks[1]?.available).toBe(false);
            expect(catalog.tracks[1]?.size).toBe(0);

            const leafRes = yield* client.execute(
              HttpClientRequest.get(
                `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/02-night-of-sakura.mp3`,
              ),
            );
            expect(leafRes.status).toBe(404);
          }),
        );
      }

      if (dirLinkOk) {
        yield* withRadioServer({ dirOverride: dirLink }, emptyHome, (client) =>
          Effect.gen(function* () {
            const okRes = yield* client.execute(
              HttpClientRequest.get(
                `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`,
              ),
            );
            expect(okRes.status).toBe(200);
            expect(yield* okRes.text).toBe(FIXTURE_BYTES);
          }),
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("degrades gracefully when T3CODE_KYOTO_RADIO_DIR points to a missing path", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const emptyHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kyoto-home-" });
      const missingDir = path.join(emptyHome, "does-not-exist");

      yield* withRadioServer(undefined, emptyHome, (client) =>
        Effect.gen(function* () {
          const catalogRes = yield* client.execute(
            HttpClientRequest.get(KyotoRainRadio.KYOTO_RAIN_RADIO_TRACKS_PATH),
          );
          expect(catalogRes.status).toBe(200);
          const catalog =
            (yield* catalogRes.json) as unknown as KyotoRainRadio.KyotoRainRadioCatalog;
          expect(catalog.available).toBe(false);
          expect(catalog.tracks.every((t) => !t.available && t.size === 0)).toBe(true);
          expect(catalog.rain.available).toBe(false);
          expect(catalog.rain.size).toBe(0);

          const getAudio = yield* client.execute(
            HttpClientRequest.get(
              `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`,
            ),
          );
          expect(getAudio.status).toBe(404);

          const headAudio = yield* client.execute(
            HttpClientRequest.make("HEAD")(
              `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`,
            ),
          );
          expect(headAudio.status).toBe(404);
        }),
      ).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({ [KyotoRainRadio.KYOTO_RAIN_RADIO_DIR_ENV]: missingDir }),
          ),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
