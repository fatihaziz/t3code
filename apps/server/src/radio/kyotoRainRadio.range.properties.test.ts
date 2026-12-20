import * as NodeEffectCrypto from "@effect/platform-node/NodeCrypto";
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

/** Deterministic PRNG (Mulberry32) so property checks are reproducible. */
const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const sha256 = (bytes: Uint8Array) =>
  Effect.promise(() => globalThis.crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)));

const withServer = <A, E>(
  dir: string,
  home: string,
  run: (client: HttpClient.HttpClient) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const layerApp = Layer.mergeAll(
      KyotoRainRadio.makeLayerRoutes({ dirOverride: dir }),
      ServerHttp.layerBrowserApiCors,
      ServerHttp.layerHttpCompression,
    ).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "kyoto-radio-prop-" })),
      Layer.provide(NodeEffectCrypto.layer),
      Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, home)),
    );
    const services = yield* Layer.build(
      HttpRouter.serve(layerApp, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(NodeEffectCrypto.layer),
      ),
    );
    return yield* run(Context.get(services, HttpClient.HttpClient)).pipe(
      Effect.provide(NodeEffectCrypto.layer),
    );
  });

describe("Kyoto Rain Radio HTTP Range properties (INV-KR3)", () => {
  it.effect("reassembles 200 seeded random contiguous byte partitions to exact SHA-256", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-prop-" });
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-prop-home-" });

      const rng = mulberry32(0xc0ffee42);
      const size = 4096;
      const payload = new Uint8Array(size);
      for (let i = 0; i < size; i++) {
        payload[i] = Math.floor(rng() * 256);
      }
      const expectedHash = yield* sha256(payload);
      yield* fileSystem.writeFile(path.join(dir, "01-cherry-blossom-koto-lofi.mp3"), payload);
      const url = `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`;

      yield* withServer(dir, home, (client) =>
        Effect.gen(function* () {
          // Verify full GET matches payload SHA-256.
          const full = yield* client.execute(HttpClientRequest.get(url));
          expect(full.status).toBe(200);
          expect(yield* sha256(new Uint8Array(yield* full.arrayBuffer))).toStrictEqual(
            expectedHash,
          );

          // Verify 200 contiguous seeded partition reads.
          for (let trial = 0; trial < 200; trial++) {
            const chunks: Uint8Array[] = [];
            let cursor = 0;
            while (cursor < size) {
              const span = Math.max(1, Math.floor(rng() * 1400));
              const end = Math.min(size - 1, cursor + span - 1);
              const res = yield* client.execute(
                HttpClientRequest.get(url, { headers: { range: `bytes=${cursor}-${end}` } }),
              );
              expect(res.status).toBe(206);
              expect(res.headers["content-range"]).toBe(`bytes ${cursor}-${end}/${size}`);
              const chunk = new Uint8Array(yield* res.arrayBuffer);
              expect(chunk.byteLength).toBe(end - cursor + 1);
              expect(Number(res.headers["content-length"])).toBe(chunk.byteLength);
              chunks.push(chunk);
              cursor = end + 1;
            }
            const combined = new Uint8Array(size);
            let offset = 0;
            for (const c of chunks) {
              combined.set(c, offset);
              offset += c.byteLength;
            }
            expect(yield* sha256(combined), `trial ${trial}`).toStrictEqual(expectedHash);
          }
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("handles 0-byte and 1-byte files plus unsafe-integer bounds", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-edge-" });
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kr-edge-home-" });

      yield* fileSystem.writeFile(
        path.join(dir, "01-cherry-blossom-koto-lofi.mp3"),
        new Uint8Array(0),
      );
      yield* fileSystem.writeFile(path.join(dir, "02-night-of-sakura.mp3"), new Uint8Array([0x5a]));

      yield* withServer(dir, home, (client) =>
        Effect.gen(function* () {
          const emptyUrl = `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/01-cherry-blossom-koto-lofi.mp3`;
          const emptyGet = yield* client.execute(HttpClientRequest.get(emptyUrl));
          expect(emptyGet.status).toBe(200);
          expect(emptyGet.headers["content-length"]).toBe("0");
          expect(new Uint8Array(yield* emptyGet.arrayBuffer).byteLength).toBe(0);

          const emptyRange = yield* client.execute(
            HttpClientRequest.get(emptyUrl, { headers: { range: "bytes=0-0" } }),
          );
          expect(emptyRange.status).toBe(416);
          expect(emptyRange.headers["content-range"]).toBe("bytes */0");

          const oneUrl = `${KyotoRainRadio.KYOTO_RAIN_RADIO_AUDIO_PREFIX}/02-night-of-sakura.mp3`;
          const oneRange = yield* client.execute(
            HttpClientRequest.get(oneUrl, { headers: { range: "bytes=0-0" } }),
          );
          expect(oneRange.status).toBe(206);
          expect(oneRange.headers["content-range"]).toBe("bytes 0-0/1");
          expect(Array.from(new Uint8Array(yield* oneRange.arrayBuffer))).toEqual([0x5a]);

          const oneSuffix = yield* client.execute(
            HttpClientRequest.get(oneUrl, { headers: { range: "bytes=-1" } }),
          );
          expect(oneSuffix.status).toBe(206);
          expect(oneSuffix.headers["content-range"]).toBe("bytes 0-0/1");

          const onePast = yield* client.execute(
            HttpClientRequest.get(oneUrl, { headers: { range: "bytes=1-1" } }),
          );
          expect(onePast.status).toBe(416);
          expect(onePast.headers["content-range"]).toBe("bytes */1");

          const unsafe = yield* client.execute(
            HttpClientRequest.get(oneUrl, {
              headers: { range: "bytes=99999999999999999999999-" },
            }),
          );
          expect(unsafe.status).toBe(416);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
