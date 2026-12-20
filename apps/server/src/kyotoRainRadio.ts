import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { canonicalPath } from "./assets/AssetAccess.ts";
import { openMediaFile } from "./assets/MediaFile.ts";
import { isLoopbackOnlyRequest } from "./auth/utils.ts";
import { assetFileResponse } from "./http.ts";
import { isWithinRoot } from "./workspace/KnownWorkspaces.ts";

export const KYOTO_RAIN_RADIO_TRACKS_PATH = "/api/kyoto-rain-radio/tracks";
export const KYOTO_RAIN_RADIO_AUDIO_PREFIX = "/api/kyoto-rain-radio/audio";
export const KYOTO_RAIN_RADIO_DIR_ENV = "T3CODE_KYOTO_RADIO_DIR";

export const DEFAULT_VAULT_KYOTO_RAIN_RADIO_DIR =
  "D:/__CODING/personal/__my-vault/.fatih-agentic/antigravity/plugins/kyoto-rain-radio/tracks";

export interface KyotoRainRadioTrackMeta {
  readonly num: string;
  readonly file: string;
  readonly mime: "audio/mpeg" | "audio/ogg";
  readonly title: string;
  readonly short: string;
  readonly artist: string;
  readonly license: string;
  readonly duration: number;
  readonly mood: string;
  readonly role: "music" | "rain";
}

export interface KyotoRainRadioTrackEntry {
  readonly num: string;
  readonly file: string;
  readonly mime: "audio/mpeg" | "audio/ogg";
  readonly title: string;
  readonly short: string;
  readonly artist: string;
  readonly license: string;
  readonly duration: number;
  readonly mood: string;
  readonly size: number;
  readonly available: boolean;
  readonly url: string;
}

export interface KyotoRainRadioCatalog {
  readonly available: boolean;
  readonly tracks: ReadonlyArray<KyotoRainRadioTrackEntry>;
  readonly rain: KyotoRainRadioTrackEntry;
}

export const KYOTO_RAIN_RADIO_MUSIC_TRACKS: ReadonlyArray<KyotoRainRadioTrackMeta> = [
  {
    num: "01",
    file: "01-cherry-blossom-koto-lofi.mp3",
    mime: "audio/mpeg",
    title: "Japanese Lofi Koto - Cherry Blossom",
    short: "Cherry Blossom Koto",
    artist: "BMNC",
    license: "CC BY-ND 4.0",
    duration: 177.31,
    mood: "Lofi koto beat",
    role: "music",
  },
  {
    num: "02",
    file: "02-night-of-sakura.mp3",
    mime: "audio/mpeg",
    title: "Night of Sakura",
    short: "Night of Sakura",
    artist: "Archer Sounds",
    license: "CC BY-ND 3.0",
    duration: 174.03,
    mood: "Midnight cherry blossoms",
    role: "music",
  },
  {
    num: "03",
    file: "03-sakura-meditate-beat.mp3",
    mime: "audio/mpeg",
    title: "Sakura Meditate Beat",
    short: "Sakura Meditate",
    artist: "moodmode",
    license: "CC BY-NC-ND 3.0",
    duration: 129.52,
    mood: "Calm chill beat (personal/NC)",
    role: "music",
  },
  {
    num: "04",
    file: "04-sakura-garden-flute.mp3",
    mime: "audio/mpeg",
    title: "Sakura Garden - Japanese Spiritual Flute",
    short: "Sakura Garden Flute",
    artist: "MemoryMusic",
    license: "CC BY-NC-ND 3.0",
    duration: 118.05,
    mood: "Bamboo flute calm (personal/NC)",
    role: "music",
  },
  {
    num: "05",
    file: "05-kyoto-no-oto.mp3",
    mime: "audio/mpeg",
    title: "Kyoto no oto",
    short: "Kyoto no oto",
    artist: "The Kyoto Connection",
    license: "CC BY 3.0",
    duration: 192.03,
    mood: "Kyoto ambient soundscape",
    role: "music",
  },
];

export const KYOTO_RAIN_RADIO_RAIN_TRACK: KyotoRainRadioTrackMeta = {
  num: "R",
  file: "rain-chishakuin-temple-kyoto.ogg",
  mime: "audio/ogg",
  title: "Chishakuin Temple Rain (Kyoto)",
  short: "Chishakuin Rain",
  artist: "OR poiesis",
  license: "CC BY-SA 3.0",
  duration: 182.59,
  mood: "Real Kyoto temple rain on stones",
  role: "rain",
};

export const ALLOWED_KYOTO_RAIN_RADIO_TRACKS: ReadonlyMap<string, KyotoRainRadioTrackMeta> =
  new Map(
    [...KYOTO_RAIN_RADIO_MUSIC_TRACKS, KYOTO_RAIN_RADIO_RAIN_TRACK].map((track) => [
      track.file,
      track,
    ]),
  );

const BASE_SECURITY_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
} as const;

const audioUrlFor = (file: string) => `${KYOTO_RAIN_RADIO_AUDIO_PREFIX}/${file}`;

const toCatalogEntry = (
  meta: KyotoRainRadioTrackMeta,
  available: boolean,
  size: number,
): KyotoRainRadioTrackEntry => ({
  num: meta.num,
  file: meta.file,
  mime: meta.mime,
  title: meta.title,
  short: meta.short,
  artist: meta.artist,
  license: meta.license,
  duration: meta.duration,
  mood: meta.mood,
  size,
  available,
  url: audioUrlFor(meta.file),
});

const notFoundResponse = () =>
  HttpServerResponse.text("Not Found", {
    status: 404,
    headers: BASE_SECURITY_HEADERS,
  });

const forbiddenResponse = () =>
  HttpServerResponse.text("Forbidden", {
    status: 403,
    headers: BASE_SECURITY_HEADERS,
  });

const tryCanonicalDirectory = Effect.fn("KyotoRainRadio.tryCanonicalDirectory")(function* (
  candidate: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const resolved = Option.getOrNull(yield* Effect.option(canonicalPath(candidate)));
  if (resolved === null) return null;
  const info = Option.getOrNull(yield* Effect.option(fileSystem.stat(resolved)));
  if (info === null || info.type !== "Directory") return null;
  return resolved;
});

/**
 * Resolves the canonical Kyoto Rain Radio tracks directory per request.
 * When `overrideDir` or `T3CODE_KYOTO_RADIO_DIR` is non-empty, it is authoritative
 * (no fallback to default vault/plugin directories).
 */
export const resolveKyotoRainRadioDir = Effect.fn("KyotoRainRadio.resolveDir")(function* (
  overrideDir?: string | null,
) {
  const explicitRaw =
    overrideDir !== undefined
      ? overrideDir
      : Option.getOrNull(
          yield* Config.String(KYOTO_RAIN_RADIO_DIR_ENV).pipe(Config.option, Effect.orDie),
        );
  const explicit = typeof explicitRaw === "string" ? explicitRaw.trim() : "";
  if (explicit.length > 0) {
    return yield* tryCanonicalDirectory(explicit);
  }

  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const candidates = [
    DEFAULT_VAULT_KYOTO_RAIN_RADIO_DIR,
    path.join(home, ".gemini", "config", "plugins", "kyoto-rain-radio", "tracks"),
  ];
  for (const candidate of candidates) {
    const resolved = yield* tryCanonicalDirectory(candidate);
    if (resolved !== null) return resolved;
  }
  return null;
});

// Keep one public rain URL. Both catalog size and byte-range reads must use
// the same mix, including for installations with only the original recording.
const openRadioTrack = Effect.fn("KyotoRainRadio.openTrack")(function* (
  canonicalDir: string,
  meta: KyotoRainRadioTrackMeta,
) {
  const path = yield* Path.Path;
  const candidates = meta.role === "rain" ? ["rain-chishakuin-t3.ogg", meta.file] : [meta.file];
  for (const name of candidates) {
    const filePath = path.join(canonicalDir, name);
    if (!isWithinRoot(path, filePath, canonicalDir)) continue;
    const file = yield* openMediaFile(filePath).pipe(Effect.orElseSucceed(() => null));
    if (file && (name === meta.file || Number(file.info.size) > 0)) return { file, filePath };
  }
  return null;
});

const inspectTrackFile = Effect.fn("KyotoRainRadio.inspectTrackFile")(function* (
  canonicalDir: string,
  meta: KyotoRainRadioTrackMeta,
) {
  const opened = yield* Effect.scoped(openRadioTrack(canonicalDir, meta));
  const size = Number(opened?.file.info.size);
  if (!Number.isSafeInteger(size) || size < 0) {
    return toCatalogEntry(meta, false, 0);
  }
  return toCatalogEntry(meta, true, size);
});

const resolveAllowlistedTrack = (rawFile: string): KyotoRainRadioTrackMeta | undefined => {
  if (!rawFile || rawFile.includes("/") || rawFile.includes("\\") || rawFile.includes("\0")) {
    return undefined;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawFile);
  } catch {
    return undefined;
  }
  if (
    decoded !== rawFile ||
    decoded.includes("/") ||
    decoded.includes("\\") ||
    decoded.includes("\0") ||
    decoded.includes("..")
  ) {
    return undefined;
  }
  return ALLOWED_KYOTO_RAIN_RADIO_TRACKS.get(decoded);
};

export interface KyotoRainRadioRouteOptions {
  readonly dirOverride?: string | null;
}

export const makeLayerRoutes = (options?: KyotoRainRadioRouteOptions) => {
  const tracksRoute = HttpRouter.add(
    "GET",
    KYOTO_RAIN_RADIO_TRACKS_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!isLoopbackOnlyRequest(request)) {
        return forbiddenResponse();
      }
      const canonicalDir = yield* resolveKyotoRainRadioDir(options?.dirOverride);
      if (canonicalDir === null) {
        const emptyCatalog: KyotoRainRadioCatalog = {
          available: false,
          tracks: KYOTO_RAIN_RADIO_MUSIC_TRACKS.map((meta) => toCatalogEntry(meta, false, 0)),
          rain: toCatalogEntry(KYOTO_RAIN_RADIO_RAIN_TRACK, false, 0),
        };
        return yield* HttpServerResponse.json(emptyCatalog, {
          headers: BASE_SECURITY_HEADERS,
        }).pipe(Effect.orDie);
      }

      const tracks = yield* Effect.forEach(
        KYOTO_RAIN_RADIO_MUSIC_TRACKS,
        (meta) => inspectTrackFile(canonicalDir, meta),
        { concurrency: 6 },
      );
      const rain = yield* inspectTrackFile(canonicalDir, KYOTO_RAIN_RADIO_RAIN_TRACK);
      const available = rain.available || tracks.some((track) => track.available);
      const catalog: KyotoRainRadioCatalog = {
        available,
        tracks,
        rain,
      };
      return yield* HttpServerResponse.json(catalog, { headers: BASE_SECURITY_HEADERS }).pipe(
        Effect.orDie,
      );
    }),
  );

  const audioRoute = HttpRouter.add(
    "GET",
    `${KYOTO_RAIN_RADIO_AUDIO_PREFIX}/:file`,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!isLoopbackOnlyRequest(request)) {
        return forbiddenResponse();
      }
      const params = yield* HttpRouter.params;
      const rawFile = params.file ?? "";
      const meta = resolveAllowlistedTrack(rawFile);
      if (!meta) {
        return notFoundResponse();
      }

      // Guard against encoded traversal or stray segments that a router might normalize.
      const pathname = request.url.split("?", 1)[0] ?? "";
      if (!pathname.endsWith(`/${meta.file}`)) {
        return notFoundResponse();
      }

      const canonicalDir = yield* resolveKyotoRainRadioDir(options?.dirOverride);
      if (canonicalDir === null) {
        return notFoundResponse();
      }

      // Let the request scope own `opened` so the file descriptor stays valid until streaming ends.
      const opened = yield* openRadioTrack(canonicalDir, meta);
      if (!opened) {
        return notFoundResponse();
      }
      const method = request.method === "HEAD" ? "HEAD" : "GET";
      return yield* assetFileResponse(
        {
          path: opened.filePath,
          fileName: meta.file,
          mimeType: meta.mime,
          file: opened.file,
        },
        method === "GET" ? request.headers.range : undefined,
        request.headers["if-range"],
        method,
      ).pipe(
        Effect.orElseSucceed(() =>
          HttpServerResponse.text("Internal Server Error", {
            status: 500,
            headers: BASE_SECURITY_HEADERS,
          }),
        ),
      );
    }),
  );

  return Layer.mergeAll(tracksRoute, audioRoute);
};

export const layerRoutes = makeLayerRoutes();
