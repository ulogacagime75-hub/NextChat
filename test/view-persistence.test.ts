import { jest } from "@jest/globals";
import { waitFor } from "@testing-library/react";
import { indexedDBStorage } from "../app/utils/indexedDB-storage";
import { unlock, viewStorage, lock } from "../app/account/vault";

test("pure chat selection only writes an encrypted cursor; edits still persist the real store", async () => {
  unlock({
    id: "00000000-0000-4000-8000-000000000001",
    email: "a@example.invalid",
    vault: "12".repeat(32),
  });
  const key = "chat-next-web-store";
  const view = viewStorage()!;
  view.write("selected", "session-3000");
  const sessions = Array.from({ length: 5000 }, (_, i) => ({
    id: "session-" + i,
    messages: [] as string[],
  }));
  const value = JSON.stringify({
    version: 3.3,
    state: { sessions, currentSessionIndex: 1, _hasHydrated: true },
  });
  const get = jest
    .spyOn(indexedDBStorage, "getItem")
    .mockImplementation(async (name) => (name === key ? value : null));
  const set = jest
    .spyOn(indexedDBStorage, "setItem")
    .mockResolvedValue(undefined);
  try {
    const { useChatStore } = await import("../app/store/chat");
    await waitFor(() =>
      expect(useChatStore.getState()._hasHydrated).toBe(true),
    );
    const store = useChatStore.getState();
    expect(store.currentSession().id).toBe("session-3000");
    const notify = jest.fn();
    const unsubscribe = useChatStore.subscribe(notify);
    expect(set.mock.calls.some(([name]) => name === key)).toBe(false);
    set.mockClear();
    const serialize = jest.spyOn(JSON, "stringify");
    try {
      for (let index = 0; index < 100; index++) store.selectSession(index);
      store.selectSession(99);
      store.selectSession(-1);
      expect(serialize).not.toHaveBeenCalled();
    } finally {
      serialize.mockRestore();
    }
    expect(notify).toHaveBeenCalledTimes(100);
    expect(useChatStore.getState().viewEpoch).toBe(100);
    expect(useChatStore.getState().sessions).toBe(store.sessions);
    expect(view.read("selected")).toBe("session-99");
    expect(JSON.stringify(localStorage)).not.toContain("session-99");
    expect(set).not.toHaveBeenCalled();
    store.updateTargetSession(store.currentSession(), (session) => {
      session.topic = "modified";
    });
    expect(set).toHaveBeenCalledWith(key, expect.stringContaining("modified"));
    expect(useChatStore.getState().viewEpoch).toBe(100);
    unsubscribe();

    // A legacy snapshot must still go through migration and save once.
    set.mockClear();
    get.mockResolvedValue(
      JSON.stringify({
        version: 3.2,
        state: {
          sessions: [{ id: "legacy", mask: { modelConfig: {} }, messages: [] }],
          currentSessionIndex: 0,
          _hasHydrated: true,
        },
      }),
    );
    await useChatStore.persist.rehydrate();
    expect(useChatStore.getState().currentSession().id).toBe("legacy");
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(
      key,
      expect.stringContaining('"compressModel":""'),
    );
  } finally {
    get.mockRestore();
    set.mockRestore();
    lock();
    localStorage.clear();
  }
});

test("a stale tab or another account cannot reuse a cursor even for matching local IDs", async () => {
  async function open(n: number) {
    jest.resetModules();
    const vault = await import("../app/account/vault");
    vault.unlock({
      id: "00000000-0000-4000-8000-00000000000" + n,
      email: n + "@example.invalid",
      vault: String(n).repeat(64),
    });
    return vault;
  }
  const key = "page:shared-session:shared-message";
  const a = await open(1);
  const old = a.viewStorage()!;
  try {
    expect(old.write(key, "private-a")).toBe(true);
    const cipher = localStorage.getItem(Object.keys(localStorage)[0])!;
    a.lock();
    expect(old.read(key)).toBeNull();
    expect(old.write(key, "stale")).toBe(false);
    const b = await open(2);
    const view = b.viewStorage()!;
    expect(view.read(key)).toBeNull();
    expect(view.write(key, "private-b")).toBe(true);
    const target = Object.keys(localStorage).find((k) =>
      k.includes("000000000002"),
    )!;
    localStorage.setItem(target, cipher);
    expect(view.read(key)).toBeNull();
    b.lock();
    const reloaded = await open(1);
    expect(reloaded.viewStorage()!.read(key)).toBe("private-a");
    reloaded.lock();
  } finally {
    a.lock();
    localStorage.clear();
  }
});
