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
    let previousCompact = false;
    const measure = () => {
      frame = 0;
      if (view && Math.abs(view.scale - 1) > 0.01) return;
      // During rotation the layout may have resized before the visual
      // viewport catches up. Don't place send beyond either lower edge.
      const height = Math.floor(
        Math.min(view?.height ?? window.innerHeight, window.innerHeight),
      );
      const width = window.innerWidth;
      if (height <= 0 || width <= 0) return; // Transient zero during rotation / resume.
      const compact = height <= 540;
      if (
        previousWidth &&
        (previousWidth !== width || previousCompact !== compact)
      ) {
        // Measure before line wraps or reader insets change. A keyboard
        // opening in portrait can cross the compact threshold at fixed width.
        el
          .querySelector("[data-nc-reader]")
          ?.dispatchEvent(new Event("nc-reader-reflow"));
      }
      previousWidth = width;
      previousCompact = compact;
      el.style.setProperty("--visible-width", width + "px");
      el.style.setProperty("--visible-height", height + "px");
      el.style.setProperty(
        "--visible-top",
        Math.max(
          0,
          Math.min(view?.offsetTop ?? 0, window.innerHeight - height),
        ) + "px",
      );
      el.toggleAttribute("data-nc-compact", compact);
      el.toggleAttribute("data-nc-shallow", height <= 230);
      // Header + composer + one line and margins use about 135 CSS pixels.
      el.toggleAttribute("data-nc-minimal", height <= 135);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const unsubscribe = subscribe(schedule);
    view?.addEventListener("resize", schedule);
    view?.addEventListener("scroll", schedule);
    window.addEventListener("orientationchange", schedule);
    window.addEventListener("focusout", schedule);
    window.addEventListener("focusin", schedule);
    return () => {
      unsubscribe();
      view?.removeEventListener("resize", schedule);
      view?.removeEventListener("scroll", schedule);
      window.removeEventListener("orientationchange", schedule);
      window.removeEventListener("focusout", schedule);
      window.removeEventListener("focusin", schedule);
      if (frame) cancelAnimationFrame(frame);
      el.style.removeProperty("--visible-width");
      el.style.removeProperty("--visible-height");
      el.style.removeProperty("--visible-top");
      el.removeAttribute("data-nc-compact");
      el.removeAttribute("data-nc-shallow");
      el.removeAttribute("data-nc-minimal");
    };
  }, [enabled, ref]);
}
