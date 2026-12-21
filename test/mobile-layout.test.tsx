import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { useRef } from "react";
import {
  singlePane,
  useMobileScreen,
  useMobileViewport,
} from "@/app/components/use-mobile-screen";

const { innerWidth, innerHeight, visualViewport, matchMedia } = window;
afterEach(() => {
  Object.assign(window, {
    innerWidth,
    innerHeight,
    visualViewport,
    matchMedia,
  });
});

test.each([
  [393, 852, true, true],
  [844, 390, true, true],
  [916, 285, true, true],
  [704, 780, true, true],
  [1024, 768, true, false],
  [844, 390, false, false],
  [1280, 800, false, false],
  [580, 800, false, true],
] as const)("navigation for %sx%s touch=%s", (width, height, touch, single) => {
  expect(singlePane(width, height, touch)).toBe(single);
});

test("orientation, input changes and restored pages re-evaluate navigation", () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  Object.assign(window, {
    innerWidth: 844,
    innerHeight: 390,
    matchMedia: () => media,
  });
  const { result } = renderHook(useMobileScreen);
  expect(result.current).toBe(true);
  media.matches = false;
  act(() => {
    media.dispatchEvent(new Event("change"));
  });
  expect(result.current).toBe(false);
  Object.assign(window, { innerWidth: 390, innerHeight: 844 });
  fireEvent.resize(window);
  expect(result.current).toBe(true);
  Object.assign(window, { innerWidth: 1200, innerHeight: 820 });
  fireEvent(window, new Event("nc-view-restored"));
  expect(result.current).toBe(false);
});

test("keyboard pan, transient zero and zoom don't hide the composer or switch modes", async () => {
  function Layout({ enabled }: { enabled: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useMobileViewport(ref, enabled);
    return (
      <div ref={ref}>
        <div data-nc-reader="" />
      </div>
    );
  }
  const view = Object.assign(new EventTarget(), {
    height: 390,
    offsetTop: 0,
    scale: 1,
  });
  Object.assign(window, { visualViewport: view });
  const { container, rerender } = render(<Layout enabled />);
  const el = container.firstElementChild as HTMLElement;
  const oldInsets: boolean[] = [];
  el.firstElementChild!.addEventListener("nc-reader-reflow", () => {
    oldInsets.push(el.hasAttribute("data-nc-compact"));
  });
  const height = () => el.style.getPropertyValue("--visible-height");
  const frame = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  expect(height()).toBe("390px");
  view.height = 0;
  view.dispatchEvent(new Event("resize"));
  await frame();
  expect(height()).toBe("390px");
  view.height = 165;
  view.offsetTop = 42;
  view.dispatchEvent(new Event("resize"));
  view.dispatchEvent(new Event("scroll"));
  await frame();
  expect(el.style.getPropertyValue("--visible-top")).toBe("42px");
  expect(height()).toBe("165px");
  expect(el).toHaveAttribute("data-nc-shallow");
  view.height = 90;
  view.scale = 2;
  view.dispatchEvent(new Event("resize"));
  await frame();
  expect(height()).toBe("165px");
  expect(el).not.toHaveAttribute("data-nc-minimal");
  view.scale = 1;
  view.dispatchEvent(new Event("resize"));
  await frame();
  expect(height()).toBe("90px");
  expect(el).toHaveAttribute("data-nc-minimal");
  // Chrome can update layout before publishing the next visual viewport.
  Object.assign(window, { innerHeight: 310 });
  view.height = 800;
  fireEvent(window, new Event("orientationchange"));
  await frame();
  expect(height()).toBe("310px");
  expect(el.style.getPropertyValue("--visible-top")).toBe("0px");
  expect(el).not.toHaveAttribute("data-nc-minimal");
  expect(el).not.toHaveAttribute("data-nc-shallow");
  expect(oldInsets).toEqual([]);
  Object.assign(window, { innerHeight: 800 });
  fireEvent(window, new Event("focusout"));
  await frame();
  expect(height()).toBe("800px");
  expect(el).not.toHaveAttribute("data-nc-compact");
  expect(oldInsets).toEqual([true]);
  view.height = 340;
  view.dispatchEvent(new Event("resize"));
  await frame();
  expect(oldInsets).toEqual([true, false]);
  rerender(<Layout enabled={false} />);
  view.scale = 1;
  view.dispatchEvent(new Event("resize"));
  await frame();
  expect(height()).toBe("");
  expect(el).not.toHaveAttribute("data-nc-shallow");
  expect(el).not.toHaveAttribute("data-nc-minimal");
  expect(el).not.toHaveAttribute("data-nc-compact");
});
