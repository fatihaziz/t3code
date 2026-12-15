import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  type ChatCanvasMeasurements,
} from "./canvasStore";

const threadRef = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const measurements = (width: number, height = 900): ChatCanvasMeasurements => ({
  width,
  height,
  padding: 48,
  maxChatWidth: 768,
  maxHtmlPreviewWidth: 768,
  minChatWidth: 640,
  detailsCardWidth: 280,
  composerHeight: 180,
  timelineGutter: 0,
  findBar: null,
});

describe("chat canvas model", () => {
  it("never reserves side width for the thread status bar across desktop and narrow widths", () => {
    const resolve = (width: number, detailsCardInlineOpen: boolean, narrowestWidth = width) =>
      resolveChatCanvasModel({
        measurements: { ...measurements(width), narrowestWidth },
        detailsCardMeasurement: null,
        threadRef,
        preview: null,
        detailsCardInlineOpen,
      });
    for (const [width, narrowestWidth] of [
      [1400, 1400],
      [1108, 1108],
      [1028, 1028],
      [900, 900],
      [420, 420],
      [1400, 900],
    ] as const) {
      const open = resolve(width, true, narrowestWidth);
      const closed = resolve(width, false, narrowestWidth);
      expect(open.detailsCardMode).toBe("popover");
      expect(closed.detailsCardMode).toBe("popover");
      expect(open.detailsCardPlacement).toBeNull();
      expect(open.layout).toEqual(closed.layout);
      const chatWidth = Math.min(768, width - 96);
      expect(open.layout.chat).toEqual({
        left: (width - chatWidth) / 2,
        width: chatWidth,
        insetStart: 0,
        insetEnd: 0,
      });
    }
  });

  it("keeps a dragged preview and the chat lane stable when details open", () => {
    const resolve = (detailsCardInlineOpen: boolean, fullContentHeight: number | null = 400) =>
      resolveChatCanvasModel({
        measurements: measurements(1100, 300),
        detailsCardMeasurement:
          fullContentHeight === null ? null : { threadRef, width: 280, fullContentHeight },
        threadRef,
        preview: {
          key: "browser:one",
          width: 320,
          position: { x: 760, y: 150 },
          source: { width: 1600, height: 1000 },
        },
        detailsCardInlineOpen,
      });
    const open = resolve(true);
    const closed = resolve(false);
    expect(open.detailsCardMode).toBe("popover");
    expect(closed.detailsCardMode).toBe("popover");
    expect(resolve(false, null).detailsCardMode).toBe("popover");
    expect(open.layout).toEqual(closed.layout);
    expect(closed.layout).toEqual(resolve(false, 0).layout);
    expect(open.layout.overlapsDetailsCard).toBe(false);
    expect(closed.layout.overlapsDetailsCard).toBe(false);
  });

  it("keeps state identity when a measurement repeats", () => {
    const store = createChatCanvasStore();
    store.getState().setMeasurements(measurements(1400), false);
    const before = store.getState();
    store.getState().setMeasurements(measurements(1400), false);
    store.getState().measureDetailsCard({ threadRef, width: 280, fullContentHeight: 300 });
    const measured = store.getState();
    store.getState().measureDetailsCard({ threadRef, width: 280, fullContentHeight: 300 });
    expect(measured.measurements).toBe(before.measurements);
    expect(store.getState()).toBe(measured);
    store.getState().setMeasurements({ ...measurements(1400), narrowestWidth: 900 }, false);
    expect(store.getState().measurements.narrowestWidth).toBe(900);
    expect(store.getState()).not.toBe(measured);
  });
});
