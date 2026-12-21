import { hasHorizontalScroller } from "../HistorySwipeNavigation";

export function attachProfileSwipe(
  sidebar: HTMLElement,
  select: (direction: -1 | 1) => string,
  announce: (name: string | null) => void,
) {
  let last: number | undefined;
  let horizontal = 0;
  let vertical = 0;
  let ignored = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let animation: Animation | undefined;
  const begin = () => {
    last = undefined;
  };
  const end = () => {
    ignored = true;
  };
  const onWheel = (event: WheelEvent) => {
    if (last === undefined || event.timeStamp - last > 220) {
      horizontal = 0;
      vertical = 0;
      ignored = false;
    }
    last = event.timeStamp;
    if (ignored) return;
    if (
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      event.defaultPrevented ||
      event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL
    )
      return end();
    horizontal += event.deltaX;
    vertical += Math.abs(event.deltaY);
    if (vertical >= 8 && vertical * 2 >= Math.abs(horizontal)) return end();
    if (Math.abs(horizontal) < 8 || Math.abs(horizontal) <= vertical * 2) return;
    if (hasHorizontalScroller(event.composedPath())) return end();
    event.preventDefault();
    if (Math.abs(horizontal) < 64) return;
    end();
    const direction = horizontal > 0 ? 1 : -1;
    const name = select(direction);
    announce(name);
    clearTimeout(timer);
    timer = setTimeout(() => announce(null), 850);
    animation?.cancel();
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      animation = sidebar.querySelector('[data-slot="sidebar-content"]')?.animate(
        [
          { transform: `translateX(${direction * 24}px)`, opacity: 0.55 },
          { transform: "translateX(0)", opacity: 1 },
        ],
        { duration: 165, easing: "ease-out" },
      );
    }
  };

  sidebar.dataset.profileSwipe = "";
  const unsubscribeBegin = window.desktopBridge?.onTrackpadScrollBegin(begin);
  const unsubscribeEnd = window.desktopBridge?.onTrackpadScrollEnd(end);
  sidebar.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    delete sidebar.dataset.profileSwipe;
    sidebar.removeEventListener("wheel", onWheel);
    unsubscribeBegin?.();
    unsubscribeEnd?.();
    clearTimeout(timer);
    animation?.cancel();
  };
}
