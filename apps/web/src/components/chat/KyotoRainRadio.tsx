import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  CloudRainIcon,
  Disc3Icon,
  Music2Icon,
  PauseIcon,
  PlayIcon,
  Repeat1Icon,
  RepeatIcon,
  RotateCcwIcon,
  ShuffleIcon,
  SkipBackIcon,
  SkipForwardIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { memo, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useStableCallback } from "../../hooks/useStableCallback";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Slider } from "../ui/slider";
import {
  KYOTO_RAIN_RADIO_TRACKS_PATH,
  DEFAULT_KYOTO_RADIO_PREFS,
  clampSeekTime,
  clampVolume,
  decodeKyotoRadioCatalog,
  effectiveAudioVolume,
  formatDuration,
  loadKyotoRadioPrefs,
  nextLoopMode,
  resolveNextTrackIndex,
  resolvePrevTrackIndex,
  resolveRadioUrl,
  saveKyotoRadioPrefs,
  shouldAutoAdvanceAfterError,
  type KyotoRadioCatalog,
  type KyotoRadioPrefs,
} from "./KyotoRainRadio.logic";

export interface KyotoRainRadioMiniPlayerProps {
  readonly httpBaseUrl: string | null;
}

const SEEK_SCALE = 1000;

const catalogAtom = Atom.family((url: string) =>
  Atom.make(
    HttpClient.get(new URL(url, document.baseURI).href).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.map(decodeKyotoRadioCatalog),
      Effect.provide(FetchHttpClient.layer),
      Effect.scoped,
    ),
  ),
);

export const KyotoRainRadioMiniPlayer = memo(function KyotoRainRadioMiniPlayer({
  httpBaseUrl,
}: KyotoRainRadioMiniPlayerProps) {
  const url = resolveRadioUrl(httpBaseUrl, KYOTO_RAIN_RADIO_TRACKS_PATH);
  const result = useAtomValue(catalogAtom(url));
  if (!AsyncResult.isSuccess(result) || !result.value?.available) return null;
  return <RadioControls key={url} httpBaseUrl={httpBaseUrl} catalog={result.value} />;
});

function useAudioChannel(volume: number) {
  const ref = useRef<HTMLAudioElement | null>(null);
  const attach = useStableCallback((node: HTMLAudioElement | null) => {
    if (!node) return;
    ref.current = node;
    node.volume = volume;
    return () => {
      ref.current = null;
      node.pause();
      node.removeAttribute("src");
      node.load();
    };
  });
  return { ref, attach };
}

function RadioControls({
  httpBaseUrl,
  catalog,
}: KyotoRainRadioMiniPlayerProps & { readonly catalog: KyotoRadioCatalog }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<KyotoRadioPrefs>(() => loadKyotoRadioPrefs());
  const [isPlaying, setIsPlaying] = useState(false);
  const [isRainPlaying, setIsRainPlaying] = useState(false);
  const rainAttempt = useRef<symbol | null>(null);
  const playableTracks = catalog.tracks.filter((track) => track.available);
  const [trackIndex, setTrackIndex] = useState(() =>
    Math.max(
      0,
      playableTracks.findIndex((track) => track.file === prefs.lastTrack),
    ),
  );
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { ref: musicRef, attach: attachMusic } = useAudioChannel(
    effectiveAudioVolume(prefs.volume, prefs.muted),
  );
  const { ref: rainRef, attach: attachRain } = useAudioChannel(
    effectiveAudioVolume(prefs.rainVolume, prefs.muted),
  );
  const isSeekingRef = useRef(false);
  const errorStreakRef = useRef(0);
  const failedSourcesRef = useRef<{ music: boolean; rain: boolean }>({ music: false, rain: false });

  const rainAvailable = catalog.rain.available;
  const currentTrack = playableTracks[trackIndex] ?? playableTracks[0] ?? null;
  const activeTrackUrl = currentTrack ? resolveRadioUrl(httpBaseUrl, currentTrack.url) : null;
  const rainUrl = rainAvailable && catalog ? resolveRadioUrl(httpBaseUrl, catalog.rain.url) : null;

  const updatePrefs = (updater: (prev: KyotoRadioPrefs) => KyotoRadioPrefs) => {
    const next = updater(prefs);
    if (musicRef.current) musicRef.current.volume = effectiveAudioVolume(next.volume, next.muted);
    if (rainRef.current) rainRef.current.volume = effectiveAudioVolume(next.rainVolume, next.muted);
    saveKyotoRadioPrefs(next);
    setPrefs(next);
  };

  const playElementSafe = async (el: HTMLAudioElement | null, onFail: () => void) => {
    if (!el) return false;
    try {
      await el.play();
      return true;
    } catch {
      onFail();
      return false;
    }
  };

  const rainFailed = () => {
    rainAttempt.current = null;
    failedSourcesRef.current.rain = true;
    setIsRainPlaying(false);
    setErrorMessage(gt`Playback failed. Check audio availability and try again.`);
  };

  const startRain = (reload = false) => {
    const rain = rainRef.current;
    if (!rain || !rainUrl || isRainPlaying || rainAttempt.current) return;
    const attempt = Symbol();
    rainAttempt.current = attempt;
    failedSourcesRef.current.rain = false;
    if (!failedSourcesRef.current.music) setErrorMessage(null);
    if (reload || rain.error || rain.getAttribute("src") !== rainUrl) {
      rain.setAttribute("src", rainUrl);
      rain.load();
    }
    void rain.play().then(
      () => {
        if (rainAttempt.current !== attempt || rainRef.current !== rain) return;
        rainAttempt.current = null;
        setIsRainPlaying(true);
      },
      () => {
        if (rainAttempt.current === attempt && rainRef.current === rain) rainFailed();
      },
    );
  };

  const setRain = (enabled: boolean, volume = prefs.rainVolume) => {
    updatePrefs((prev) => ({ ...prev, rainEnabled: enabled, rainVolume: volume }));
    if (enabled) {
      startRain();
      return;
    }
    rainAttempt.current = null;
    rainRef.current?.pause();
    setIsRainPlaying(false);
    failedSourcesRef.current.rain = false;
    if (!failedSourcesRef.current.music) setErrorMessage(null);
  };

  const toggleRain = () =>
    setRain(
      !isRainPlaying && !rainAttempt.current,
      prefs.rainVolume || DEFAULT_KYOTO_RADIO_PREFS.rainVolume,
    );

  const startTrackAt = (index: number, autoPlay: boolean) => {
    const target = playableTracks[index];
    if (!target) return;
    setTrackIndex(index);
    setCurrentTime(0);
    setDuration(target.duration);
    updatePrefs((prev) => ({ ...prev, lastTrack: target.file }));
    const music = musicRef.current;
    if (!music) return;
    const targetUrl = resolveRadioUrl(httpBaseUrl, target.url);
    if (music.getAttribute("src") !== targetUrl) {
      music.setAttribute("src", targetUrl);
      music.load();
    }
    if (autoPlay) {
      failedSourcesRef.current.music = false;
      setErrorMessage(null);
      void playElementSafe(music, () => {
        failedSourcesRef.current.music = true;
        setIsPlaying(false);
        setErrorMessage(gt`Playback failed. Check audio availability and try again.`);
      }).then((ok) => {
        if (ok) {
          errorStreakRef.current = 0;
          failedSourcesRef.current.music = false;
          setIsPlaying(true);
        }
      });
      if (prefs.rainEnabled) startRain();
    }
  };

  const toggleMusic = () => {
    const music = musicRef.current;
    if (!music || !currentTrack || !activeTrackUrl) return;
    if (isPlaying) {
      music.pause();
      setIsPlaying(false);
      return;
    }
    failedSourcesRef.current.music = false;
    setErrorMessage(null);
    if (music.getAttribute("src") !== activeTrackUrl) {
      music.setAttribute("src", activeTrackUrl);
      music.load();
    }
    music.volume = effectiveAudioVolume(prefs.volume, prefs.muted);
    void playElementSafe(music, () => {
      failedSourcesRef.current.music = true;
      setIsPlaying(false);
      setErrorMessage(gt`Playback failed. Check audio availability and try again.`);
    }).then((ok) => {
      if (ok) {
        errorStreakRef.current = 0;
        failedSourcesRef.current.music = false;
        setIsPlaying(true);
      }
    });
    if (prefs.rainEnabled) startRain();
  };

  const handleNext = () => {
    const nextIndex = resolveNextTrackIndex(trackIndex, playableTracks.length, {
      shuffle: prefs.shuffle,
      loop: prefs.loop,
    });
    if (nextIndex === null) {
      musicRef.current?.pause();
      setIsPlaying(false);
      return;
    }
    startTrackAt(nextIndex, isPlaying);
  };

  const handlePrev = () => {
    const prevIndex = resolvePrevTrackIndex(trackIndex, playableTracks.length, {
      shuffle: prefs.shuffle,
      loop: prefs.loop,
    });
    if (prevIndex === null) return;
    startTrackAt(prevIndex, isPlaying);
  };

  const handleTrackEnded = () => {
    const nextIndex = resolveNextTrackIndex(trackIndex, playableTracks.length, {
      shuffle: prefs.shuffle,
      loop: prefs.loop,
    });
    if (nextIndex === null) {
      setIsPlaying(false);
      return;
    }
    if (nextIndex === trackIndex && musicRef.current) {
      musicRef.current.currentTime = 0;
      void playElementSafe(musicRef.current, () => setIsPlaying(false));
      return;
    }
    startTrackAt(nextIndex, true);
  };

  const handleAudioError = () => {
    errorStreakRef.current += 1;
    failedSourcesRef.current.music = true;
    setErrorMessage(gt`Playback failed. Check audio availability and try again.`);
    if (shouldAutoAdvanceAfterError(errorStreakRef.current, playableTracks.length) && isPlaying) {
      const nextIndex = resolveNextTrackIndex(trackIndex, playableTracks.length, {
        shuffle: prefs.shuffle,
        loop: prefs.loop,
      });
      if (nextIndex !== null && nextIndex !== trackIndex) {
        startTrackAt(nextIndex, true);
        return;
      }
    }
    setIsPlaying(false);
  };

  const handleRetry = () => {
    const retryRain = failedSourcesRef.current.rain;
    const retryMusic = failedSourcesRef.current.music || !retryRain;
    errorStreakRef.current = 0;
    failedSourcesRef.current = { music: false, rain: false };
    setErrorMessage(null);
    if (retryMusic && currentTrack && activeTrackUrl && musicRef.current) {
      const music = musicRef.current;
      music.setAttribute("src", activeTrackUrl);
      music.load();
      void playElementSafe(music, () => {
        failedSourcesRef.current.music = true;
        setIsPlaying(false);
        setErrorMessage(gt`Playback failed. Check audio availability and try again.`);
      }).then((ok) => {
        if (ok) setIsPlaying(true);
      });
    }
    if (retryRain) startRain(true);
  };

  const effectiveDuration = duration > 0 ? duration : (currentTrack?.duration ?? 0);
  const seekSliderValue =
    effectiveDuration > 0
      ? Math.round((clampSeekTime(currentTime, effectiveDuration) / effectiveDuration) * SEEK_SCALE)
      : 0;

  const commitSeek = (rawValue: number) => {
    const targetTime = clampSeekTime(
      (rawValue / SEEK_SCALE) * effectiveDuration,
      effectiveDuration,
    );
    setCurrentTime(targetTime);
    if (musicRef.current) {
      musicRef.current.currentTime = targetTime;
    }
  };

  // Hide cleanly while loading or when backend routes are unavailable.
  if (!playableTracks.length && !rainAvailable) {
    return null;
  }

  const rainOnly = !isPlaying && isRainPlaying;
  const pillLabel = isPlaying && currentTrack ? currentTrack.short : gt`Radio`;
  const LoopIcon = prefs.loop === "one" ? Repeat1Icon : RepeatIcon;

  return (
    <div
      data-kyoto-radio-pill
      data-kyoto-radio-state={
        errorMessage ? "error" : isPlaying ? "playing" : rainOnly ? "rain-only" : "idle"
      }
      className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-border/55 bg-background/55 px-1 py-0.5 text-2xs text-foreground/85 [-webkit-app-region:no-drag]"
    >
      {/* Keep audio elements mounted outside the portal so closing the popover keeps playback alive. */}
      <audio
        ref={attachMusic}
        preload="metadata"
        onTimeUpdate={(event) => {
          if (!isSeekingRef.current) {
            setCurrentTime(event.currentTarget.currentTime);
          }
        }}
        onLoadedMetadata={(event) => {
          const nextDuration = event.currentTarget.duration;
          if (Number.isFinite(nextDuration) && nextDuration > 0) {
            setDuration(nextDuration);
          }
        }}
        onEnded={handleTrackEnded}
        onError={handleAudioError}
      />
      <audio ref={attachRain} loop preload="metadata" onError={rainFailed} />

      <SharedTooltipTrigger
        label={isPlaying ? gt`Pause radio` : gt`Play radio`}
        side="top"
        render={
          <button
            type="button"
            aria-label={isPlaying ? gt`Pause radio` : gt`Play radio`}
            aria-pressed={isPlaying}
            onClick={toggleMusic}
            className={cn(
              "inline-flex size-4.5 items-center justify-center rounded-full transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-ring",
              isPlaying && "text-warning",
            )}
          />
        }
      >
        {isPlaying ? (
          <PauseIcon aria-hidden className="size-3 shrink-0" />
        ) : (
          <PlayIcon aria-hidden className="size-3 shrink-0" />
        )}
      </SharedTooltipTrigger>

      <span className="hidden max-w-[110px] items-center gap-1 truncate px-0.5 sm:inline-flex">
        <Disc3Icon
          aria-hidden
          className={cn(
            "size-3 shrink-0",
            isPlaying ? "text-warning motion-safe:animate-pulse" : "text-muted-foreground",
          )}
        />
        <span className="truncate">{pillLabel}</span>
      </span>

      {rainAvailable ? (
        <SharedTooltipTrigger
          label={isRainPlaying ? gt`Disable rain` : gt`Enable rain`}
          side="top"
          render={
            <button
              type="button"
              aria-label={gt`Toggle rain ambience`}
              aria-pressed={isRainPlaying}
              onClick={toggleRain}
              className={cn(
                "inline-flex size-4.5 items-center justify-center rounded-full transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-ring",
                isRainPlaying ? "text-warning" : "text-muted-foreground",
              )}
            />
          }
        >
          <CloudRainIcon aria-hidden className="size-3 shrink-0" />
        </SharedTooltipTrigger>
      ) : null}

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label={open ? gt`Close radio controls` : gt`Open radio controls`}
          aria-expanded={open}
          render={
            <button
              type="button"
              className="relative inline-flex size-4.5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-ring"
            />
          }
        >
          {errorMessage ? (
            <span
              aria-hidden
              className="absolute top-0 right-0 size-1.5 rounded-full bg-destructive"
            />
          ) : null}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
              open ? "rotate-0" : "rotate-180",
            )}
          />
        </PopoverTrigger>

        <PopoverPopup
          side="top"
          align="end"
          width="md"
          padding="none"
          aria-label={gt`Kyoto Rain Radio`}
        >
          <div className="flex flex-col gap-3 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-3xs font-semibold tracking-wider uppercase text-warning">
                  {gt`Kyoto Rain Radio`}
                </p>
                <p className="truncate text-xs font-medium text-popover-foreground">
                  {currentTrack ? currentTrack.title : gt`Kyoto Rain`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="micro"
                  aria-label={gt`Toggle shuffle`}
                  aria-pressed={prefs.shuffle}
                  onClick={() => updatePrefs((prev) => ({ ...prev, shuffle: !prev.shuffle }))}
                >
                  <ShuffleIcon
                    aria-hidden
                    className={cn("size-3.5", prefs.shuffle && "text-warning")}
                  />
                </Button>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="micro"
                  aria-label={gt`Toggle loop`}
                  aria-pressed={prefs.loop !== "off"}
                  onClick={() =>
                    updatePrefs((prev) => ({ ...prev, loop: nextLoopMode(prev.loop) }))
                  }
                >
                  <LoopIcon
                    aria-hidden
                    className={cn("size-3.5", prefs.loop !== "off" && "text-warning")}
                  />
                </Button>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="micro"
                  aria-label={prefs.muted ? gt`Unmute audio` : gt`Mute audio`}
                  aria-pressed={prefs.muted}
                  onClick={() => updatePrefs((prev) => ({ ...prev, muted: !prev.muted }))}
                >
                  {prefs.muted ? (
                    <VolumeXIcon aria-hidden className="size-3.5 text-destructive-foreground" />
                  ) : (
                    <Volume2Icon aria-hidden className="size-3.5" />
                  )}
                </Button>
              </div>
            </div>

            {errorMessage ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-md border border-destructive/35 bg-destructive/10 px-2 py-1.5 text-2xs text-destructive-foreground"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">{errorMessage}</span>
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="micro"
                  onClick={handleRetry}
                  className="shrink-0"
                >
                  <RotateCcwIcon aria-hidden className="size-3" />
                  <span>{gt`Retry`}</span>
                </Button>
              </div>
            ) : null}

            <div className="flex items-center justify-center gap-2">
              <Button
                type="button"
                variant="ghost-muted"
                size="sm"
                aria-label={gt`Previous track`}
                onClick={handlePrev}
              >
                <SkipBackIcon aria-hidden className="size-4" />
              </Button>
              <button
                type="button"
                aria-label={isPlaying ? gt`Pause radio` : gt`Play radio`}
                onClick={toggleMusic}
                className="inline-flex h-8 min-w-10 items-center justify-center border focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring rounded-full border-warning/50 bg-warning/20 text-warning hover:border-warning/70 hover:bg-warning/30"
              >
                {isPlaying ? (
                  <PauseIcon aria-hidden className="size-4" />
                ) : (
                  <PlayIcon aria-hidden className="size-4" />
                )}
              </button>
              <Button
                type="button"
                variant="ghost-muted"
                size="sm"
                aria-label={gt`Next track`}
                onClick={handleNext}
              >
                <SkipForwardIcon aria-hidden className="size-4" />
              </Button>
            </div>

            <div className="flex flex-col gap-1">
              <Slider
                min={0}
                max={SEEK_SCALE}
                value={seekSliderValue}
                thumbLabel={gt`Seek track position`}
                onValueChange={(value) => {
                  const next = Array.isArray(value) ? (value[0] ?? 0) : value;
                  isSeekingRef.current = true;
                  setCurrentTime(
                    clampSeekTime((next / SEEK_SCALE) * effectiveDuration, effectiveDuration),
                  );
                }}
                onValueCommitted={(value) => {
                  const next = Array.isArray(value) ? (value[0] ?? 0) : value;
                  isSeekingRef.current = false;
                  commitSeek(next);
                }}
              />
              <div className="flex items-center justify-between text-3xs text-muted-foreground tabular-nums">
                <span>{formatDuration(currentTime)}</span>
                <span>{formatDuration(effectiveDuration)}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/50 bg-background/40 px-2.5 py-2">
              <div className={cn("flex flex-col gap-0.5", prefs.muted && "opacity-45")}>
                <div className="flex items-center justify-between text-3xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Music2Icon aria-hidden className="size-3" />
                    <span>{gt`Music`}</span>
                  </span>
                  <span className="tabular-nums">{prefs.volume}%</span>
                </div>
                <Slider
                  min={0}
                  max={100}
                  value={prefs.volume}
                  thumbLabel={gt`Music volume`}
                  onValueChange={(value) => {
                    const next = Array.isArray(value) ? (value[0] ?? 0) : value;
                    updatePrefs((prev) => ({ ...prev, volume: clampVolume(next) }));
                  }}
                />
              </div>

              <div className={cn("flex flex-col gap-0.5", prefs.muted && "opacity-45")}>
                <div className="flex items-center justify-between text-3xs text-muted-foreground">
                  <button
                    type="button"
                    aria-pressed={isRainPlaying}
                    disabled={!rainAvailable}
                    onClick={toggleRain}
                    className="inline-flex items-center gap-1 rounded-sm hover:text-foreground aria-pressed:text-warning focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
                  >
                    <CloudRainIcon aria-hidden className="size-3" />
                    <span>{gt`Kyoto Rain`}</span>
                  </button>
                  <span className="tabular-nums">{prefs.rainVolume}%</span>
                </div>
                <Slider
                  min={0}
                  max={100}
                  value={prefs.rainVolume}
                  disabled={!rainAvailable}
                  thumbLabel={gt`Rain volume`}
                  onValueChange={(value) => {
                    const next = Array.isArray(value) ? (value[0] ?? 0) : value;
                    const volume = clampVolume(next);
                    setRain(volume > 0, volume);
                  }}
                />
              </div>
            </div>

            <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto pr-0.5">
              {playableTracks.map((track, idx) => {
                const active = currentTrack?.file === track.file;
                return (
                  <li key={track.file}>
                    <button
                      type="button"
                      onClick={() => startTrackAt(idx, true)}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left transition-colors",
                        active
                          ? "border-warning/35 bg-warning/12 text-popover-foreground"
                          : "border-transparent hover:border-border/50 hover:bg-accent/60 text-foreground/85",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="w-4 shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                          {track.num}
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-2xs font-medium">{track.short}</span>
                          <span className="truncate text-3xs text-muted-foreground">
                            {track.artist} · {track.license}
                          </span>
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                        {formatDuration(track.duration)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            <p className="border-t border-border/45 pt-2 text-3xs text-muted-foreground">
              {gt`Rain field recording: Chishakuin Temple, Kyoto. Tracks under Creative Commons.`}
            </p>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
