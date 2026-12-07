// @effect-diagnostics-next-line nodeBuiltinImport:off -- NodeHttpServer.make takes a Node server factory.
import * as NodeHttp from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Mime from "effect/http/Mime";
import { AcceptingGuestRoute } from "./GuestShareService.ts";
import * as GuestHttp from "./http.ts";

const GuestBuildManifest = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      file: Schema.String,
      isEntry: Schema.optional(Schema.Boolean),
      imports: Schema.optional(Schema.Array(Schema.String)),
      dynamicImports: Schema.optional(Schema.Array(Schema.String)),
      css: Schema.optional(Schema.Array(Schema.String)),
      assets: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
);

/** The only file names the listener can open come from the installed guest entry's build graph. */
function guestBuildAssets(manifest: typeof GuestBuildManifest.Type) {
  const assets = new Set<string>();
  const visited = new Set<string>();
  const queue = ["guest.html"];
  if (!manifest["guest.html"]?.isEntry) return null;
  for (let index = 0; index < queue.length; index++) {
    const key = queue[index]!;
    if (visited.has(key)) continue;
    visited.add(key);
    const entry = manifest[key];
    if (!entry || (key !== "guest.html" && entry.isEntry)) return null;
    for (const file of [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]) {
      if (
        !/^assets\/(?:[\w.-]+\/)*[\w.-]+$/.test(file) ||
        file.split("/").some((segment) => segment === "." || segment === "..") ||
        /\.(?:html?|map)$/i.test(file)
      )
        return null;
      assets.add("/" + file);
    }
    queue.push(...(entry.imports ?? []), ...(entry.dynamicImports ?? []));
  }
  return assets;
}

export const serve = Effect.fn("guest.serveIndependent")(function* (
  config: { readonly origin: string; readonly port: number },
  staticDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const html = yield* fs.readFile(path.join(staticDir, "guest.html"));
  const allowed = yield* fs
    .readFileString(path.join(staticDir, ".vite", "manifest.json"))
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(GuestBuildManifest)),
      Effect.map(guestBuildAssets),
    );
  if (allowed === null)
    return yield* new Cause.NoSuchElementError("Missing or invalid guest build assets");
  const page = HttpRouter.add(
    "GET",
    "/guest",
    HttpServerResponse.uint8Array(html, {
      contentType: "text/html; charset=utf-8",
      headers: {
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      },
    }),
  );
  const assets = HttpRouter.add(
    "GET",
    "/assets/*",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const pathname = request.url.split("?", 1)[0]!;
      if (!allowed.has(pathname)) return HttpServerResponse.empty({ status: 404 });
      const bytes = yield* fs.readFile(path.join(staticDir, pathname.slice(1)));
      return HttpServerResponse.uint8Array(bytes, {
        contentType: Option.getOrElse(Mime.getType(pathname), () => "application/octet-stream"),
        headers: {
          "x-content-type-options": "nosniff",
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 404 }))),
  );
  const guestRoutes = Layer.mergeAll(page, assets, GuestHttp.layer);
  const server = yield* NodeHttpServer.make(NodeHttp.createServer, {
    host: "127.0.0.1",
    port: config.port,
  });
  yield* HttpRouter.serve(guestRoutes, {
    disableListenLog: true,
    disableLogger: true,
    middleware: (handler) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        request.method === "POST" &&
        request.headers.origin !== undefined &&
        request.headers.origin !== config.origin
          ? Effect.succeed(HttpServerResponse.empty({ status: 403 }))
          : Effect.provideService(handler, AcceptingGuestRoute, "independent"),
      ),
  }).pipe(Layer.provide(Layer.succeed(HttpServer.HttpServer, server)), Layer.fresh, Layer.build);
  return server.address;
});
