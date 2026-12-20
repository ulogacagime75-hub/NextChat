import { useLayoutEffect, useSyncExternalStore, type RefObject } from "react";

export const MOBILE_MAX_WIDTH = 600;

// Reserve two panes for a usable list and reader. A short touch display
// still needs phone navigation when turned sideways. A mouse-first laptop
// doesn't switch just because it also has a touchscreen.
export function singlePane(width: number, height: number, touch: boolean) {
  return (
    width <= MOBILE_MAX_WIDTH || (touch && (width <= 720 || height <= 540))
  );
}

const touchQuery = "(pointer: coarse), (hover: none) and (any-pointer: coarse)";

function mobile() {
  const touch =
    window.matchMedia?.(touchQuery)?.matches ?? navigator.maxTouchPoints > 0;
  return singlePane(window.innerWidth, window.innerHeight, touch);
}

function subscribe(update: () => void) {
  const media = window.matchMedia?.(touchQuery);
  media?.addEventListener?.("change", update);
  window.addEventListener("resize", update);
  window.addEventListener("pageshow", update);
  window.addEventListener("nc-view-restored", update);
  return () => {
    media?.removeEventListener?.("change", update);
    window.removeEventListener("resize", update);
    window.removeEventListener("pageshow", update);
    window.removeEventListener("nc-view-restored", update);
  };
}

export function useMobileScreen() {
  return useSyncExternalStore(subscribe, mobile, () => false);
}

// Keyboard and address-bar movements change the *visible* area, not the
// navigation mode. Keep these measurements local to the unlocked view.
export function useMobileViewport(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const view = window.visualViewport;
    let frame = 0;
    let previousWidth = 0;
    const measure = () => {
      frame = 0;
      if (view && Math.abs(view.scale - 1) > 0.01) return;
      const height = Math.floor(view?.height ?? window.innerHeight);
      const width = window.innerWidth;
      if (height <= 0 || width <= 0) return; // Transient zero during rotation / resume.
      if (previousWidth && previousWidth !== width) {
        // The previous width is still in effect, so the reader can measure
        // the visible paragraph before the next line wrap.
        el
          .querySelector("[data-nc-reader]")
          ?.dispatchEvent(new Event("nc-reader-reflow"));
      }
      previousWidth = width;
      el.style.setProperty("--visible-width", width + "px");
      el.style.setProperty("--visible-height", height + "px");
      el.style.setProperty(
        "--visible-top",
        Math.max(0, view?.offsetTop ?? 0) + "px",
      );
      el.toggleAttribute("data-nc-compact", height <= 540);
      el.toggleAttribute("data-nc-shallow", height <= 230);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const unsubscribe = subscribe(schedule);
    view?.addEventListener("resize", schedule);
    view?.addEventListener("scroll", schedule);
    return () => {
      unsubscribe();
      view?.removeEventListener("resize", schedule);
      view?.removeEventListener("scroll", schedule);
      if (frame) cancelAnimationFrame(frame);
      el.style.removeProperty("--visible-width");
      el.style.removeProperty("--visible-height");
      el.style.removeProperty("--visible-top");
      el.removeAttribute("data-nc-compact");
      el.removeAttribute("data-nc-shallow");
    };
  }, [enabled, ref]);
}
