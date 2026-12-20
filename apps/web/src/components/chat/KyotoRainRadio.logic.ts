import * as Schema from "effect/Schema";

import { resolveAssetUrl } from "../../assets/assetUrls";
import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

export const KYOTO_RAIN_RADIO_STORAGE_KEY = "t3code:kyoto-rain-radio-prefs";
export const KYOTO_RAIN_RADIO_TRACKS_PATH = "/api/kyoto-rain-radio/tracks";
export const KYOTO_RAIN_RADIO_AUDIO_PREFIX = "/api/kyoto-rain-radio/audio";

export type KyotoRadioLoopMode = "all" | "one" | "off";

export const KyotoRadioTrackSchema = Schema.Struct({
  num: Schema.String,
  file: Schema.String,
  mime: Schema.String,
  title: Schema.String,
  short: Schema.String,
  artist: Schema.String,
  license: Schema.String,
  duration: Schema.Number,
  mood: Schema.String,
  size: Schema.Number,
  available: Schema.Boolean,
  url: Schema.String,
});
export type KyotoRadioTrack = typeof KyotoRadioTrackSchema.Type;

export const KyotoRadioCatalogSchema = Schema.Struct({
  available: Schema.Boolean,
  tracks: Schema.Array(KyotoRadioTrackSchema),
  rain: KyotoRadioTrackSchema,
});
export type KyotoRadioCatalog = typeof KyotoRadioCatalogSchema.Type;

export const KyotoRadioPrefsSchema = Schema.Struct({
  volume: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(100)),
  rainVolume: Schema.Number.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(100),
  ),
  rainEnabled: Schema.Boolean,
  shuffle: Schema.Boolean,
  loop: Schema.Literals(["all", "one", "off"]),
  muted: Schema.Boolean,
  lastTrack: Schema.NullOr(Schema.String),
});
export type KyotoRadioPrefs = typeof KyotoRadioPrefsSchema.Type;

export const DEFAULT_KYOTO_RADIO_PREFS: KyotoRadioPrefs = {
  volume: 78,
  rainVolume: 38,
  rainEnabled: true,
  shuffle: false,
  loop: "all",
  muted: false,
  lastTrack: null,
};

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)));
}

export function clampSeekTime(time: number, duration: number): number {
  if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) {
    return 0;
  }
  return Math.min(duration, Math.max(0, time));
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function nextLoopMode(mode: KyotoRadioLoopMode): KyotoRadioLoopMode {
  switch (mode) {
    case "all":
      return "one";
    case "one":
      return "off";
    case "off":
      return "all";
  }
}

export function effectiveAudioVolume(volumePercent: number, muted: boolean): number {
  if (muted) return 0;
  return clampVolume(volumePercent) / 100;
}

export function resolveNextTrackIndex(
  current: number,
  count: number,
  options: {
    readonly shuffle: boolean;
    readonly loop: KyotoRadioLoopMode;
    readonly rng?: () => number;
  },
): number | null {
  if (count <= 0) return null;
  const safeCurrent = Math.min(
    count - 1,
    Math.max(0, Math.trunc(Number.isFinite(current) ? current : 0)),
  );
  if (options.loop === "one") return safeCurrent;
  if (options.shuffle && count > 1) {
    const rand = options.rng ?? Math.random;
    const raw = rand();
    const offset = Math.min(
      count - 2,
      Math.max(0, Math.floor((Number.isFinite(raw) ? raw : 0) * (count - 1))),
    );
    return (safeCurrent + 1 + offset) % count;
  }
  const next = safeCurrent + 1;
  if (next >= count) {
    return options.loop === "all" ? 0 : null;
  }
  return next;
}

export function resolvePrevTrackIndex(
  current: number,
  count: number,
  options: {
    readonly shuffle: boolean;
    readonly loop: KyotoRadioLoopMode;
    readonly rng?: () => number;
  },
): number | null {
  if (count <= 0) return null;
  const safeCurrent = Math.min(
    count - 1,
    Math.max(0, Math.trunc(Number.isFinite(current) ? current : 0)),
  );
  if (options.loop === "one") return safeCurrent;
  if (options.shuffle && count > 1) {
    const rand = options.rng ?? Math.random;
    const raw = rand();
    const offset = Math.min(
      count - 2,
      Math.max(0, Math.floor((Number.isFinite(raw) ? raw : 0) * (count - 1))),
    );
    return (safeCurrent + 1 + offset) % count;
  }
  const prev = safeCurrent - 1;
  if (prev < 0) {
    return options.loop === "all" ? count - 1 : 0;
  }
  return prev;
}

export function shouldAutoAdvanceAfterError(
  consecutiveErrors: number,
  availableCount: number,
): boolean {
  return availableCount > 0 && consecutiveErrors < availableCount;
}

export function loadKyotoRadioPrefs(): KyotoRadioPrefs {
  try {
    const stored = getLocalStorageItem(KYOTO_RAIN_RADIO_STORAGE_KEY, KyotoRadioPrefsSchema);
    if (!stored) return DEFAULT_KYOTO_RADIO_PREFS;
    return {
      volume: clampVolume(stored.volume),
      rainVolume: clampVolume(stored.rainVolume),
      rainEnabled: stored.rainEnabled,
      shuffle: stored.shuffle,
      loop: stored.loop,
      muted: stored.muted,
      lastTrack: stored.lastTrack,
    };
  } catch {
    return DEFAULT_KYOTO_RADIO_PREFS;
  }
}

export function saveKyotoRadioPrefs(prefs: KyotoRadioPrefs): void {
  try {
    setLocalStorageItem(
      KYOTO_RAIN_RADIO_STORAGE_KEY,
      {
        ...prefs,
        volume: clampVolume(prefs.volume),
        rainVolume: clampVolume(prefs.rainVolume),
      },
      KyotoRadioPrefsSchema,
    );
  } catch {
    // Ignore storage quota or privacy-mode failures cleanly.
  }
}

const decodeCatalog = Schema.decodeUnknownSync(KyotoRadioCatalogSchema);

export function decodeKyotoRadioCatalog(raw: unknown): KyotoRadioCatalog | null {
  try {
    return decodeCatalog(raw);
  } catch {
    return null;
  }
}

export function resolveRadioUrl(httpBaseUrl: string | null, relativeUrl: string): string {
  if (/^https?:\/\//i.test(relativeUrl)) return relativeUrl;
  const normalized = relativeUrl.startsWith("/") ? relativeUrl : `/${relativeUrl}`;
  if (httpBaseUrl) {
    const resolved = resolveAssetUrl(httpBaseUrl, normalized);
    if (resolved) return resolved;
  }
  return normalized;
}
