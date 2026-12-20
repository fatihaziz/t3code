import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_KYOTO_RADIO_PREFS,
  KYOTO_RAIN_RADIO_STORAGE_KEY,
  clampSeekTime,
  clampVolume,
  decodeKyotoRadioCatalog,
  effectiveAudioVolume,
  formatDuration,
  loadKyotoRadioPrefs,
  nextLoopMode,
  resolveNextTrackIndex,
  resolvePrevTrackIndex,
  saveKyotoRadioPrefs,
  shouldAutoAdvanceAfterError,
  type KyotoRadioLoopMode,
} from "./KyotoRainRadio.logic";

const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const createMemoryStorage = (): Storage => {
  const store = new Map<string, string>();
  return {
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()].at(index) ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
};

describe("Kyoto Rain Radio state invariants (INV-KR5, INV-KR6)", () => {
  let memoryStorage: Storage;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage: memoryStorage });
  });

  it("INV-KR5: resolveNextTrackIndex / resolvePrevTrackIndex stay total and shuffle never repeats current when N > 1", () => {
    const rng = mulberry32(0x51a7b123);
    const loopModes: ReadonlyArray<KyotoRadioLoopMode> = ["all", "one", "off"];

    expect(resolveNextTrackIndex(0, 0, { shuffle: false, loop: "all", rng })).toBeNull();
    expect(resolvePrevTrackIndex(0, 0, { shuffle: true, loop: "off", rng })).toBeNull();

    for (let trial = 0; trial < 500; trial++) {
      const count = 1 + Math.floor(rng() * 8);
      const current = Math.floor(rng() * count);
      const shuffle = rng() > 0.5;
      const loop = loopModes[Math.floor(rng() * loopModes.length)]!;

      const next = resolveNextTrackIndex(current, count, { shuffle, loop, rng });
      const prev = resolvePrevTrackIndex(current, count, { shuffle, loop, rng });

      if (loop === "one") {
        expect(next).toBe(current);
        expect(prev).toBe(current);
      } else if (shuffle && count > 1) {
        expect(next).not.toBeNull();
        expect(next).not.toBe(current);
        expect(next!).toBeGreaterThanOrEqual(0);
        expect(next!).toBeLessThan(count);
        expect(prev).not.toBeNull();
        expect(prev).not.toBe(current);
      } else if (loop === "off" && current === count - 1) {
        expect(next).toBeNull();
      } else {
        expect(next).not.toBeNull();
        expect(next!).toBeGreaterThanOrEqual(0);
        expect(next!).toBeLessThan(count);
      }

      if (prev !== null) {
        expect(prev).toBeGreaterThanOrEqual(0);
        expect(prev).toBeLessThan(count);
      }
    }
  });

  it("INV-KR5: cycles loop modes deterministically and preserves stored volumes across mute toggles", () => {
    expect(nextLoopMode("all")).toBe("one");
    expect(nextLoopMode("one")).toBe("off");
    expect(nextLoopMode("off")).toBe("all");

    const musicSlider = 64;
    const rainSlider = 42;
    expect(effectiveAudioVolume(musicSlider, false)).toBeCloseTo(0.64);
    expect(effectiveAudioVolume(rainSlider, false)).toBeCloseTo(0.42);
    expect(effectiveAudioVolume(musicSlider, true)).toBe(0);
    expect(effectiveAudioVolume(rainSlider, true)).toBe(0);
    // Unmuting restores the exact stored slider percentages.
    expect(effectiveAudioVolume(musicSlider, false)).toBeCloseTo(0.64);
    expect(effectiveAudioVolume(rainSlider, false)).toBeCloseTo(0.42);
  });

  it("INV-KR5: clampSeekTime, clampVolume, and formatDuration handle invalid and boundary inputs", () => {
    expect(clampSeekTime(Number.NaN, 120)).toBe(0);
    expect(clampSeekTime(50, 0)).toBe(0);
    expect(clampSeekTime(50, -10)).toBe(0);
    expect(clampSeekTime(50, Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampSeekTime(-5, 120)).toBe(0);
    expect(clampSeekTime(999, 120)).toBe(120);
    expect(clampSeekTime(45.5, 120)).toBe(45.5);

    expect(clampVolume(-50)).toBe(0);
    expect(clampVolume(150)).toBe(100);
    expect(clampVolume(Number.NaN)).toBe(0);
    expect(clampVolume(37.6)).toBe(38);

    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(-5)).toBe("0:00");
    expect(formatDuration(Number.NaN)).toBe("0:00");
    expect(formatDuration(65.9)).toBe("1:05");
    expect(formatDuration(192.03)).toBe("3:12");
  });

  it("INV-KR6: error-loop breaker stops auto-advance after at most N failures", () => {
    expect(shouldAutoAdvanceAfterError(0, 5)).toBe(true);
    expect(shouldAutoAdvanceAfterError(4, 5)).toBe(true);
    expect(shouldAutoAdvanceAfterError(5, 5)).toBe(false);
    expect(shouldAutoAdvanceAfterError(6, 5)).toBe(false);
    expect(shouldAutoAdvanceAfterError(0, 0)).toBe(false);
  });

  it("INV-KR6: corrupt or throwing localStorage falls back cleanly to defaults", () => {
    const corruptValues = [
      "{not json",
      "null",
      "[]",
      JSON.stringify({
        volume: 999,
        rainVolume: -1,
        rainEnabled: "yes",
        shuffle: 0,
        loop: "bad",
        muted: false,
        lastTrack: null,
      }),
      JSON.stringify({ volume: 50 }),
    ];
    for (const raw of corruptValues) {
      window.localStorage.setItem(KYOTO_RAIN_RADIO_STORAGE_KEY, raw);
      expect(loadKyotoRadioPrefs()).toEqual(DEFAULT_KYOTO_RADIO_PREFS);
    }

    const valid = {
      ...DEFAULT_KYOTO_RADIO_PREFS,
      volume: 55,
      rainVolume: 22,
      shuffle: true,
      loop: "one" as const,
      muted: true,
      lastTrack: "02-night-of-sakura.mp3",
    };
    saveKyotoRadioPrefs(valid);
    expect(loadKyotoRadioPrefs()).toEqual(valid);

    const getItemSpy = vi.spyOn(memoryStorage, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const setItemSpy = vi.spyOn(memoryStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      expect(loadKyotoRadioPrefs()).toEqual(DEFAULT_KYOTO_RADIO_PREFS);
      expect(() => saveKyotoRadioPrefs(valid)).not.toThrow();
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    }
  });

  it("INV-KR6: decodeKyotoRadioCatalog rejects malformed payloads without throwing", () => {
    expect(decodeKyotoRadioCatalog(null)).toBeNull();
    expect(decodeKyotoRadioCatalog({ available: true })).toBeNull();
    expect(decodeKyotoRadioCatalog("invalid")).toBeNull();
  });
});
