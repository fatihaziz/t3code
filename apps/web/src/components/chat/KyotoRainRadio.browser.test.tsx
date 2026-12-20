import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import stylesheet from "~/index.css?inline";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { KyotoRainRadioMiniPlayer } from "./KyotoRainRadio";
import { KYOTO_RAIN_RADIO_STORAGE_KEY, type KyotoRadioCatalog } from "./KyotoRainRadio.logic";

function mountStylesheet() {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  return {
    [Symbol.dispose]: () => {
      style.remove();
      vi.restoreAllMocks();
      document.documentElement.classList.remove("dark");
      window.localStorage.removeItem(KYOTO_RAIN_RADIO_STORAGE_KEY);
    },
  };
}

const SAMPLE_CATALOG: KyotoRadioCatalog = {
  available: true,
  tracks: [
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
      size: 4606255,
      available: true,
      url: "/api/kyoto-rain-radio/audio/01-cherry-blossom-koto-lofi.mp3",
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
      size: 4217824,
      available: true,
      url: "/api/kyoto-rain-radio/audio/02-night-of-sakura.mp3",
    },
  ],
  rain: {
    num: "R",
    file: "rain-chishakuin-temple-kyoto.ogg",
    mime: "audio/ogg",
    title: "Chishakuin Temple Rain (Kyoto)",
    short: "Chishakuin Rain",
    artist: "OR poiesis",
    license: "CC BY-SA 3.0",
    duration: 182.59,
    mood: "Real Kyoto temple rain on stones",
    size: 2457249,
    available: true,
    url: "/api/kyoto-rain-radio/audio/rain-chishakuin-temple-kyoto.ogg",
  },
};

describe("KyotoRainRadioMiniPlayer", () => {
  it.each([404, 200])(
    "hides cleanly when /tracks returns unavailable (HTTP %i)",
    async (status) => {
      using _style = mountStylesheet();
      const response =
        status === 404
          ? new Response("Not Found", { status })
          : Response.json({ ...SAMPLE_CATALOG, available: false });
      const fetchCatalog = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
      await using screen = await render(
        <TooltipProvider>
          <KyotoRainRadioMiniPlayer httpBaseUrl={`http://127.0.0.1:${status}`} />
        </TooltipProvider>,
      );
      await vi.waitFor(() => expect(fetchCatalog).toHaveBeenCalled());
      await act(async () => {
        await fetchCatalog.mock.results[0]?.value;
      });
      expect(response.bodyUsed).toBe(status === 200);
      expect(screen.container.querySelector("[data-kyoto-radio-pill]")).toBeNull();
    },
  );

  it("starts both channels from a playlist, retries rain alone and re-enables it from the slider", async () => {
    using _style = mountStylesheet();
    await page.viewport(920, 720);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(SAMPLE_CATALOG));
    await using screen = await render(
      <TooltipProvider>
        <KyotoRainRadioMiniPlayer httpBaseUrl="http://127.0.0.1:3773" />
      </TooltipProvider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Open radio controls" }));
    const music = document.querySelector<HTMLAudioElement>("audio:not([loop])");
    const rain = document.querySelector<HTMLAudioElement>("audio[loop]");
    if (!music || !rain) throw new Error("Expected both audio channels");
    for (const audio of [music, rain]) {
      vi.spyOn(audio, "load").mockImplementation(() => {});
      vi.spyOn(audio, "setAttribute").mockImplementation(() => {});
    }
    const musicPlay = vi.spyOn(music, "play").mockResolvedValue(undefined);
    const rainPlay = vi
      .spyOn(rain, "play")
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValue(undefined);
    const rainButton = page.getByRole("button", { name: "Kyoto Rain", exact: true });
    await userEvent.click(page.getByRole("button", { name: /Cherry Blossom Koto/ }));
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(rainButton).toHaveAttribute("aria-pressed", "false");
    expect(rain.setAttribute).toHaveBeenCalledWith(
      "src",
      expect.stringContaining("rain-chishakuin-temple-kyoto.ogg"),
    );
    await userEvent.click(page.getByRole("button", { name: "Retry" }));
    await expect.element(rainButton).toHaveAttribute("aria-pressed", "true");
    expect(musicPlay).toHaveBeenCalledTimes(1);
    expect(rainPlay).toHaveBeenCalledTimes(2);
    await userEvent.click(page.getByRole("button", { name: /Night of Sakura/ }));
    expect(rainPlay).toHaveBeenCalledTimes(2);
    await userEvent.click(rainButton);
    await expect.element(rainButton).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(page.getByRole("button", { name: /Cherry Blossom Koto/ }));
    expect(rainPlay).toHaveBeenCalledTimes(2);
    document.querySelector<HTMLElement>('[aria-label="Rain volume"]')?.focus();
    await userEvent.keyboard("{End}");
    await expect.element(rainButton).toHaveAttribute("aria-pressed", "true");
    expect(rainPlay).toHaveBeenCalledTimes(3);
    expect(rain.volume).toBe(1);
    expect(music.volume).toBe(0.78);
    await screen.unmount();
  });

  it("supports play/pause, rain-only mode, popover controls, mute preservation, error retry, and unmount cleanup", async () => {
    using _style = mountStylesheet();
    document.documentElement.classList.add("dark");
    await page.viewport(920, 720);
    window.localStorage.removeItem(KYOTO_RAIN_RADIO_STORAGE_KEY);
    const playMock = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pauseMock = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const loadMock = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(SAMPLE_CATALOG));

    const swallowNetworkAudioError = (event: Event) => {
      if (event.target instanceof HTMLAudioElement) {
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("error", swallowNetworkAudioError, true);
    try {
      await using screen = await render(
        <StrictMode>
          <TooltipProvider>
            <div className="flex min-h-screen items-end justify-end bg-background p-6 text-foreground">
              <KyotoRainRadioMiniPlayer httpBaseUrl="http://127.0.0.1:3773" />
            </div>
          </TooltipProvider>
        </StrictMode>,
      );

      await expect.element(page.getByRole("button", { name: "Play radio" })).toBeVisible();
      const getPill = () => document.querySelector<HTMLElement>("[data-kyoto-radio-pill]");
      expect(getPill()).not.toBeNull();

      // Start playing music + rain.
      await userEvent.click(page.getByRole("button", { name: "Play radio" }));
      await expect.poll(() => getPill()?.getAttribute("data-kyoto-radio-state")).toBe("playing");
      expect(playMock).toHaveBeenCalled();

      // Pause music -> rain keeps playing (rain-only ambient mode).
      await userEvent.click(page.getByRole("button", { name: "Pause radio" }));
      await expect.poll(() => getPill()?.getAttribute("data-kyoto-radio-state")).toBe("rain-only");

      // Open popover drawer and test controls.
      await userEvent.click(page.getByRole("button", { name: "Open radio controls" }));
      await expect.element(page.getByText("Kyoto Rain Radio")).toBeVisible();
      await expect.element(page.getByText("Cherry Blossom Koto")).toBeVisible();
      await expect.element(page.getByText("Night of Sakura")).toBeVisible();

      // Toggle shuffle & loop & mute (volumes preserved in localStorage).
      await userEvent.click(page.getByRole("button", { name: "Toggle shuffle" }));
      await userEvent.click(page.getByRole("button", { name: "Toggle loop" }));
      await userEvent.click(page.getByRole("button", { name: "Mute audio" }));
      const saved = JSON.parse(
        window.localStorage.getItem(KYOTO_RAIN_RADIO_STORAGE_KEY) ?? "{}",
      ) as {
        volume: number;
        rainVolume: number;
        shuffle: boolean;
        loop: string;
        muted: boolean;
      };
      expect(saved.volume).toBe(78);
      expect(saved.rainVolume).toBe(38);
      expect(saved.shuffle).toBe(true);
      expect(saved.loop).toBe("one");
      expect(saved.muted).toBe(true);
      for (const audio of document.querySelectorAll("audio")) expect(audio.volume).toBe(0);

      // Click second track row.
      await userEvent.click(page.getByRole("button", { name: /Night of Sakura/ }));
      await expect.poll(() => getPill()?.getAttribute("data-kyoto-radio-state")).toBe("playing");

      // Capture popover open dark-theme screenshot.
      await page.screenshot({
        path: "D:/__CODING/open-source/forks/t3code/tmp/kyoto-radio-popover-dark.png",
      });

      // Simulate rejected play() -> inline alert + Retry clears it (click inside open popover).
      playMock.mockRejectedValueOnce(new Error("NotAllowedError"));
      await userEvent.click(page.getByRole("button", { name: "Pause radio" }).last());
      await userEvent.click(page.getByRole("button", { name: "Play radio" }).last());
      await expect.element(page.getByRole("alert")).toBeVisible();

      playMock.mockResolvedValueOnce(undefined);
      await userEvent.click(page.getByRole("button", { name: "Retry" }));
      await expect.poll(() => getPill()?.getAttribute("data-kyoto-radio-state")).toBe("playing");

      // Unmount cleanup pauses both audio elements and clears src.
      const audios = Array.from(document.querySelectorAll("audio"));
      expect(audios).toHaveLength(2);
      pauseMock.mockClear();
      loadMock.mockClear();
      await screen.unmount();
      expect(pauseMock).toHaveBeenCalledTimes(2);
      expect(loadMock).toHaveBeenCalledTimes(2);
      expect(audios[0]?.getAttribute("src")).toBeNull();
      expect(audios[1]?.getAttribute("src")).toBeNull();
    } finally {
      window.removeEventListener("error", swallowNetworkAudioError, true);
    }
  });
});
