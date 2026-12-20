import { jest } from "@jest/globals";
import React, { useRef } from "react";
import { render, fireEvent, screen } from "@testing-library/react";
import { HashRouter, useLocation, useNavigate } from "react-router-dom";
import {
  accountStorage,
  lock,
  unlock,
  viewStorage,
} from "../app/account/vault";
import {
  readingWindow,
  textRevision,
  useChatPosition,
  useReadingPage,
} from "../app/components/use-chat-position";
import { useResumeChat } from "../app/components/use-resume-chat";
import { LongMessage } from "../app/components/long-message";

const id = "00000000-0000-4000-8000-000000000001";
beforeAll(() =>
  unlock({ id, email: "a@example.invalid", vault: "12".repeat(32) }),
);
beforeEach(() => localStorage.clear());
afterAll(() => {
  lock();
  localStorage.clear();
});

const fixture = "示例正文\n".repeat(8200);
function Reader({
  session,
  text = fixture,
  shifted = 0,
}: {
  session: string;
  text?: string;
  shifted?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useChatPosition(ref, session);
  const revision = textRevision(text);
  const page = useReadingPage(session, "m", revision);
  return (
    <div
      data-testid="body"
      ref={(node) => {
        ref.current = node;
        if (!node) return;
        Object.defineProperties(node, {
          scrollHeight: { value: 4200, configurable: true },
          clientHeight: { value: 320, configurable: true },
        });
        node.getBoundingClientRect = () => ({ top: 0, bottom: 320 }) as DOMRect;
        const row = node.firstElementChild!;
        row.getBoundingClientRect = () =>
          ({
            top: shifted - node.scrollTop,
            bottom: shifted - node.scrollTop + 4200,
          }) as DOMRect;
        for (const block of node.querySelectorAll<HTMLElement>(
          "[data-block-offset]",
        ))
          block.getBoundingClientRect = row.getBoundingClientRect;
      }}
    >
      <div data-reading-id="m" data-reading-rev={revision}>
        <LongMessage
          content={text}
          {...page}
          initialRaw={page.initialRaw ?? true}
        />
      </div>
    </div>
  );
}
function mount(session: string, shifted = 0, text = fixture) {
  const view = render(
    <Reader session={session} text={text} shifted={shifted} />,
  );
  const body = screen.getByTestId("body");
  const reader = body.querySelector<HTMLElement>("[data-reader-page]")!;
  reader.scrollIntoView = jest.fn();
  return { body, reader, ...view };
}

test("page 2 at 720px survives a switch and reload and follows a shifted anchor", () => {
  const a = mount("localA");
  fireEvent.click(screen.getByText("下页"));
  expect(a.reader.dataset.readerPage).toBe("1");
  const offset = a.reader.dataset.readerOffset;
  a.body.scrollTop = 720;
  fireEvent.scroll(a.body);
  a.unmount(); // flush before the debounce
  const b = mount("localB");
  expect(b.reader.dataset.readerPage).toBe("0");
  expect(b.body.scrollTop).toBe(0);
  b.unmount();
  const reopened = mount("localA");
  expect(reopened.reader.dataset.readerPage).toBe("1");
  expect(reopened.reader.dataset.readerOffset).toBe(offset);
  expect(reopened.body.scrollTop).toBe(720);
  fireEvent(window, new Event("pagehide"));
  reopened.body.scrollTop = 0;
  reopened.unmount();
  const shifted = mount("localA", 180);
  expect(shifted.body.scrollTop).toBe(900);
  expect(shifted.reader.dataset.readerPage).toBe("1");
  shifted.unmount();
  const edited = mount("localA", 0, "改" + fixture.slice(1));
  expect(edited.reader.dataset.readerPage).toBe("0");
  expect(edited.body.scrollTop).toBe(0);
  expect(JSON.stringify(localStorage)).not.toContain("示例正文");
  expect(JSON.stringify(localStorage)).not.toContain("localA");
  expect(JSON.stringify(localStorage)).not.toContain('"revision"');
});

test("resume restores a suspended cursor and bottom intent but never follows the wrong chat", () => {
  const { body } = mount("chat");
  body.scrollTop = 710;
  fireEvent(window, new Event("nc-save-draft"));
  body.scrollTop = 0;
  fireEvent(window, new Event("nc-view-restored"));
  expect(body.scrollTop).toBe(710);
  body.scrollTop = 3880;
  fireEvent(window, new Event("nc-save-draft"));
  Object.defineProperty(body, "scrollHeight", { value: 4400 });
  fireEvent(window, new Event("nc-view-restored"));
  expect(body.scrollTop).toBeGreaterThanOrEqual(4080);
});

test("rotation follows a rewrapped block until the first touch, without changing the saved format", () => {
  const { body, unmount } = mount("rotated");
  const block = body.querySelector<HTMLElement>("[data-block-offset]")!;
  let height = 600;
  block.getBoundingClientRect = () =>
    ({
      top: 150 - body.scrollTop,
      bottom: 150 + height - body.scrollTop,
      height,
    }) as DOMRect;
  body.scrollTop = 350;
  fireEvent(body, new Event("nc-reader-reflow"));
  height = 240;
  fireEvent.animationEnd(body);
  expect(body.scrollTop).toBe(230);
  fireEvent.touchStart(body);
  body.scrollTop = 270;
  fireEvent.animationEnd(body);
  expect(body.scrollTop).toBe(270);
  unmount();
  const saved = JSON.parse(viewStorage()!.read("position:rotated")!);
  expect(saved.delta).toBe(-120);
  expect(saved).not.toHaveProperty("reflowFraction");
});

test("history restores by message ID across large inserts or falls back after deletion", () => {
  const messages = Array.from({ length: 15000 }, (_, i) => ({ id: "m" + i }));
  const mark = { id: "m75", top: 720, bottom: false, start: 65 };
  expect(readingWindow(mark, messages, 1, 15001, 15)).toBe(65);
  messages.splice(0, 1000);
  expect(readingWindow(mark, messages, 1, 14001, 15)).toBe(13986);
  expect(readingWindow({ ...mark, id: "m1095" }, messages, 1, 14001, 15)).toBe(
    65,
  );
  expect(readingWindow({ ...mark, id: "m1550" }, messages, 1, 14001, 15)).toBe(
    536,
  );
});

test("optional cursor corruption is isolated and storage pressure gives drafts priority", () => {
  const view = viewStorage()!;
  view.write("position:a", "private-cursor");
  const key = Object.keys(localStorage)[0];
  expect(key).not.toContain("position:a");
  const cipher = localStorage.getItem(key)!;
  expect(cipher).not.toContain("private-cursor");
  view.write("position:b", "different");
  const other = Object.keys(localStorage).find((item) => item !== key)!;
  localStorage.setItem(other, cipher);
  expect(view.read("position:b")).toBeNull();
  localStorage.setItem(key, "damaged");
  expect(view.read("position:a")).toBeNull();
  const storage = accountStorage();
  const spy = jest
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("fixture", "QuotaExceededError");
    });
  try {
    storage.setItem("draft", "protected");
    expect(storage.getItem("draft")).toBe("protected");
    expect(localStorage.getItem(key)).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

function Routes() {
  useResumeChat();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return <button onClick={() => navigate("/")}>{pathname}</button>;
}
test("only a bare entry resumes chat, and a manual return to the list is remembered", () => {
  const view = viewStorage()!;
  view.write("screen", "/chat");
  window.history.replaceState(null, "", "/");
  const first = render(
    <HashRouter>
      <Routes />
    </HashRouter>,
  );
  fireEvent.click(screen.getByText("/chat"));
  expect(screen.getByText("/")).toBeVisible();
  expect(view.read("screen")).toBe("/");
  first.unmount();
  view.write("screen", "/chat");
  window.history.replaceState(null, "", "/#/");
  render(
    <HashRouter>
      <Routes />
    </HashRouter>,
  );
  expect(screen.getByText("/")).toBeVisible();
});
