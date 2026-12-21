import { jest } from "@jest/globals";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";

jest.unstable_mockModule("@/app/icons/drag.svg", () => ({
  default: () => null,
}));
jest.unstable_mockModule("@/app/icons/delete.svg", () => ({
  default: () => null,
}));
const selectSession = jest.fn();
const confirm = jest.fn<() => Promise<boolean>>();
const traceUI = jest.fn();
const rows = ["short", "draft", "conflict", "long"].map((topic, i) => ({
  id: "row" + i,
  topic,
  messages: [],
  lastUpdate: 1,
  mask: { avatar: topic, modelConfig: {} },
}));
const store = {
  sessions: rows,
  currentSessionIndex: -1,
  moveSession: jest.fn(),
  deleteSession: jest.fn(),
  selectSession,
};
jest.unstable_mockModule("@/app/store", () => ({
  useAccessStore: {},
  useChatStore: Object.assign(
    (selector: (s: typeof store) => unknown) => selector(store),
    { getState: () => store },
  ),
}));
jest.unstable_mockModule("@/app/locales", () => ({
  default: {
    ChatItem: { ChatItemCount: () => "count" },
    Chat: { Actions: { Delete: "删除" } },
    Home: { DeleteChat: "确认删除选中的对话？" },
  },
}));
jest.unstable_mockModule("@/app/components/mask", () => ({
  MaskAvatar: ({ avatar }: { avatar: string }) => <span>{avatar}</span>,
}));
jest.unstable_mockModule("@/app/components/ui-lib", () => ({
  showConfirm: confirm,
  showToast: jest.fn(),
}));
jest.unstable_mockModule("@/app/account/ui-trace", () => ({ traceUI }));

function Location() {
  return <output>{useLocation().pathname}</output>;
}

const originalWidth = window.innerWidth;
const originalHeight = window.innerHeight;
const touchPoints = Object.getOwnPropertyDescriptor(
  navigator,
  "maxTouchPoints",
);
const hidden = Object.getOwnPropertyDescriptor(document, "hidden");
afterEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
  Object.assign(window, {
    innerWidth: originalWidth,
    innerHeight: originalHeight,
  });
  if (touchPoints)
    Object.defineProperty(navigator, "maxTouchPoints", touchPoints);
  else Reflect.deleteProperty(navigator, "maxTouchPoints");
  if (hidden) Object.defineProperty(document, "hidden", hidden);
  else Reflect.deleteProperty(document, "hidden");
  store.sessions = rows;
  document.body.inert = false;
});

async function mount(width: number, narrow = false, points = 5) {
  const { ChatList } = await import("../app/components/chat-list");
  Object.assign(window, {
    innerWidth: width,
    innerHeight: width > 600 ? 393 : 844,
  });
  Object.defineProperty(navigator, "maxTouchPoints", {
    configurable: true,
    value: points,
  });
  return render(
    <MemoryRouter>
      <ChatList narrow={narrow} />
      <Location />
    </MemoryRouter>,
  );
}

async function hold(target: HTMLElement, ms: number) {
  const point = { clientX: 24, clientY: 24, identifier: 1, target };
  fireEvent.touchStart(target, {
    touches: [point],
    changedTouches: [point],
    cancelable: true,
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
  return fireEvent.touchEnd(target, {
    touches: [],
    changedTouches: [point],
    cancelable: true,
  });
}

// jsdom does not synthesize a browser click. Verify the library's actual
// touchend cancellation first, then exercise the button independently.
test.each([
  [393, false, 185],
  [600, false, 185],
  [601, false, 185],
  [844, false, 65],
  [844, false, 185],
  [844, true, 185],
  [1366, true, 185],
] as const)(
  "touch width=%i narrow=%s duration=%i",
  async (width, narrow, ms) => {
    await mount(width, narrow);
    jest.useFakeTimers();
    for (const [index, s] of rows.entries()) {
      const title = screen.getByText(s.topic);
      const button = title.closest("button");
      expect(button).toHaveAttribute("type", "button");
      expect(title.closest("[data-rfd-drag-handle-draggable-id]")).toBeNull();
      const grip = screen.getAllByLabelText("拖动调整会话顺序")[index];
      expect(grip).toHaveAttribute("data-rfd-drag-handle-draggable-id", s.id);
      fireEvent.click(grip);
      expect(selectSession).toHaveBeenCalledTimes(index);
      document.body.inert = true;
      fireEvent.click(title);
      expect(selectSession).toHaveBeenCalledTimes(index);
      document.body.inert = false;
      expect(await hold(title, ms)).toBe(true);
      fireEvent.click(title);
      expect(selectSession).toHaveBeenNthCalledWith(index + 1, index);
      expect(screen.getByRole("status")).toHaveTextContent("/chat");
    }
    expect(store.moveSession).not.toHaveBeenCalled();
    expect(store.deleteSession).not.toHaveBeenCalled();
    expect(traceUI.mock.calls).toEqual(
      rows.flatMap(() => [["select"], ["navigated"]]),
    );
  },
);

test("swiping and rotating keep the title tappable, long-pressing the grip still starts sorting", async () => {
  await mount(393);
  jest.useFakeTimers();
  const title = screen.getByText("short");
  const touch = { clientX: 100, clientY: 240, target: title, identifier: 1 };
  fireEvent.touchStart(title, { touches: [touch] });
  expect(
    fireEvent.touchMove(title, {
      touches: [{ ...touch, clientY: 10 }],
      cancelable: true,
    }),
  ).toBe(true);
  fireEvent.touchCancel(title, { touches: [] });
  Object.assign(window, { innerWidth: 844, innerHeight: 393 });
  fireEvent.resize(window);
  expect(await hold(title, 185)).toBe(true);
  fireEvent.click(title);
  expect(selectSession).toHaveBeenCalledTimes(1);
  expect(await hold(screen.getAllByLabelText("拖动调整会话顺序")[0], 185)).toBe(
    false,
  );
  expect(selectSession).toHaveBeenCalledTimes(1);
});

test.each([true, false])(
  "keyboard and mouse sensors stay on grip (narrow=%s)",
  async (narrow) => {
    await mount(1280, narrow, 0);
    const grip = screen.getAllByLabelText("拖动调整会话顺序")[0];
    const open = screen.getByText("short").closest("button")!;
    open.focus();
    expect(open).toHaveFocus();
    const space = { key: " ", keyCode: 32, cancelable: true };
    expect(fireEvent.keyDown(open, space)).toBe(true);
    expect(fireEvent.mouseDown(open, { button: 0, cancelable: true })).toBe(
      true,
    );
    fireEvent.mouseUp(open);
    fireEvent.click(open);
    expect(selectSession).toHaveBeenCalledTimes(1);
    grip.focus();
    expect(grip).toHaveFocus();
    expect(fireEvent.keyDown(grip, space)).toBe(false);
    expect(
      fireEvent.keyDown(grip, { key: "Escape", keyCode: 27, cancelable: true }),
    ).toBe(false);
    expect(
      fireEvent.mouseDown(grip, {
        clientX: 10,
        clientY: 10,
        button: 0,
        cancelable: true,
      }),
    ).toBe(false);
    fireEvent.mouseUp(grip);
    expect(selectSession).toHaveBeenCalledTimes(1);
    expect(store.moveSession).not.toHaveBeenCalled();
  },
);

test("desktop delete stays independent of open and drag", async () => {
  await mount(1280, false, 0);
  fireEvent.click(screen.getByRole("button", { name: "删除 conflict" }));
  expect(store.deleteSession).toHaveBeenCalledWith(2);
  expect(confirm).not.toHaveBeenCalled();
  expect(selectSession).not.toHaveBeenCalled();
});

test("after touch confirmation delete only the same chat, never a row that replaced it", async () => {
  await mount(844);
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const button = screen.getByRole("button", { name: "删除 draft" });
  await act(async () => {
    fireEvent.click(button);
  });
  expect(store.deleteSession).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(button);
    store.sessions = rows.slice().reverse();
  });
  expect(store.deleteSession).toHaveBeenCalledWith(2);
  expect(selectSession).not.toHaveBeenCalled();
});

test("hidden page rejects interactions and a pending deletion cannot finish while inert", async () => {
  await mount(393);
  confirm.mockResolvedValueOnce(true);
  const button = screen.getByRole("button", { name: "删除 draft" });
  await act(async () => {
    fireEvent.click(button);
    document.body.inert = true;
  });
  expect(store.deleteSession).not.toHaveBeenCalled();
  document.body.inert = false;
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: true,
  });
  fireEvent.click(button);
  fireEvent.click(screen.getByText("short"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(store.deleteSession).not.toHaveBeenCalled();
  expect(selectSession).not.toHaveBeenCalled();
  expect(traceUI).not.toHaveBeenCalled();
});

test("a pending delete cannot reach a new view after the list unmounts", async () => {
  const view = await mount(844);
  confirm.mockResolvedValueOnce(true);
  const button = screen.getByRole("button", { name: "删除 draft" });
  await act(async () => {
    fireEvent.click(button);
    view.unmount();
  });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(store.deleteSession).not.toHaveBeenCalled();
});

test("a stale row cannot select a different chat during account or sync updates", async () => {
  await mount(844);
  store.sessions = rows.slice().reverse();
  fireEvent.click(screen.getByText("short"));
  expect(selectSession).not.toHaveBeenCalled();
  expect(traceUI).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent(/^\/$/);
});

test.each(["active", "locked", "replaced"])(
  "keyboard reorder respects the current row and account (%s)",
  async (scenario) => {
    const { container } = await mount(1280, false, 0);
    const root = document.documentElement;
    const list = container.querySelector<HTMLElement>(
      "[data-rfd-droppable-id]",
    )!;
    const cards = container.querySelectorAll<HTMLElement>(
      "[data-rfd-draggable-id]",
    );
    const grip = screen.getAllByLabelText("拖动调整会话顺序")[0];
    // Geometry is absent in jsdom. Give the actual keyboard drag sensor four rows.
    const rect = (top: number, height: number) => ({
      x: 0,
      y: top,
      top,
      right: 260,
      left: 0,
      bottom: top + height,
      width: 260,
      height,
      toJSON: () => ({}),
    });
    Object.defineProperties(root, {
      clientWidth: { configurable: true, value: 1280 },
      clientHeight: { configurable: true, value: 800 },
    });
    try {
      list.getBoundingClientRect = () => rect(0, 240);
      cards.forEach((card, i) => {
        card.getBoundingClientRect = () => rect(i * 60, 60);
      });
      const space = { key: " ", keyCode: 32, cancelable: true };
      grip.focus();
      expect(fireEvent.keyDown(grip, space)).toBe(false);
      expect(
        fireEvent.keyDown(grip, {
          key: "ArrowDown",
          keyCode: 40,
          cancelable: true,
        }),
      ).toBe(false);
      if (scenario === "locked") document.body.inert = true;
      if (scenario === "replaced") store.sessions = rows.slice().reverse();
      expect(fireEvent.keyDown(grip, space)).toBe(false);
      if (scenario === "active")
        expect(store.moveSession).toHaveBeenCalledWith(0, 1);
      else expect(store.moveSession).not.toHaveBeenCalled();
      expect(selectSession).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(root, "clientWidth");
      Reflect.deleteProperty(root, "clientHeight");
    }
  },
);

test("two quick activations push one route, a different selection still wins", async () => {
  await mount(393);
  const first = screen.getByText("short");
  const next = screen.getByText("long");
  first.closest<HTMLElement>("[data-rfd-draggable-id]")!.scrollIntoView =
    jest.fn();
  const before = store.currentSessionIndex;
  try {
    act(() => {
      first.click();
      store.currentSessionIndex = 0;
      first.click();
      next.click();
    });
    expect(selectSession.mock.calls).toEqual([[0], [3]]);
    expect(screen.getByRole("status")).toHaveTextContent("/chat");
    store.currentSessionIndex = 3;
    next.click();
    expect(selectSession).toHaveBeenCalledTimes(2);
  } finally {
    store.currentSessionIndex = before;
  }
});
