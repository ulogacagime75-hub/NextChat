import { jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react";
import { useChatDraft } from "../app/components/use-chat-draft";
import { messageWindow } from "../app/utils/message-window";

describe("drafts in keyed chat views", () => {
  function setup() {
    const data = new Map([
      ["a", "one"],
      ["b", "two"],
    ]);
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: jest.fn((key: string, value: string) => {
        data.set(key, value);
      }),
    };
    const mount = (key: string) => renderHook(() => useChatDraft(key, storage));
    return { data, storage, mount };
  }

  test("opening and closing a draft never consumes or rewrites it", () => {
    const { mount, storage } = setup();
    const view = mount("a");
    expect(view.result.current[0]).toBe("one");
    view.unmount();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("page hide, switch and clear preserve the other conversation", () => {
    const { mount, data } = setup();
    const a = mount("a");
    act(() => a.result.current[1]("edited"));
    window.dispatchEvent(new Event("pagehide"));
    expect(data.get("a")).toBe("edited");
    a.unmount();
    const b = mount("b");
    expect(b.result.current[0]).toBe("two");
    act(() => b.result.current[1](""));
    b.unmount();
    expect(data.get("b")).toBe("");
    expect(mount("a").result.current[0]).toBe("edited");
  });

  test("a storage failure does not print draft text or overwrite saved data", () => {
    const { mount, data, storage } = setup();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      storage.setItem.mockImplementation(() => {
        throw new Error("fixture-private");
      });
      const a = mount("a");
      act(() => a.result.current[1]("fixture-private"));
      a.unmount();
      expect(data.get("a")).toBe("one");
      expect(warn.mock.calls).toEqual([["[Draft] save failed"]]);
    } finally {
      warn.mockRestore();
    }
  });
});

test("paged history matches a fresh slice after edits, inserts and deletions", () => {
  const history = Array.from({ length: 1500 }, (_, i) => i);
  const parts = [[-1], history, [2001, 2002]];
  for (const start of [0, 1, 11, 1440, 1499, 1501, 1600]) {
    expect(messageWindow(parts, start, 60)).toEqual(
      parts.flat().slice(start, start + 60),
    );
  }
  history.splice(1, 1499, 33);
  expect(messageWindow(parts, 1, 4)).toEqual([0, 33, 2001, 2002]);
  expect(messageWindow([[], [], [1]], 0, 2)).toEqual([1]);
});
