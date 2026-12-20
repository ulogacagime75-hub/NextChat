import { jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react";
import { useChatDraft } from "../app/components/use-chat-draft";

// Keep React mounted in one test environment, but start each vault as a
// fresh document would. Only synthetic identities and jsdom storage are used.
async function open(slot: number) {
  jest.resetModules();
  const vault = await import("../app/account/vault");
  const id = "00000000-0000-4000-8000-00000000000" + slot;
  vault.unlock({
    id,
    email: slot + "@example.invalid",
    vault: String(slot).repeat(64),
  });
  const storage = vault.accountStorage();
  const mount = (key = "fixture") =>
    renderHook(() => useChatDraft(key, storage));
  return { ...vault, storage, mount, rawKey: "nc:v1:" + id + ":fixture" };
}

afterEach(() => localStorage.clear());

test("background save precedes lock, survives a new document and stays local to the account", async () => {
  const sample = "未发送的草稿 📝\n第二行";
  localStorage.setItem("fixture", "legacy");
  const a = await open(1);
  const view = a.mount();
  act(() => view.result.current[1](sample));
  window.dispatchEvent(new Event("nc-save-draft"));
  const sealed = localStorage.getItem(a.rawKey)!;
  expect(sealed).toBeTruthy();
  expect(
    new TextDecoder().decode(
      Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0)),
    ),
  ).not.toContain(sample);
  expect(a.storage.getItem("fixture")).toBe(sample);
  window.dispatchEvent(new Event("pagehide"));
  a.lock();
  view.unmount();
  expect(a.storage.getItem("fixture")).toBeNull();
  const b = await open(2);
  const other = b.mount();
  expect(other.result.current[0]).toBe("");
  act(() => other.result.current[1]("B only"));
  other.unmount();
  b.lock();
  a.storage.setItem("fixture", "late callback");
  expect(localStorage.getItem(a.rawKey)).toBe(sealed);
  const resumed = await open(1);
  expect(resumed.mount().result.current[0]).toBe(sample);
  expect(resumed.mount("another").result.current[0]).toBe("");
  expect(localStorage.getItem("fixture")).toBe("legacy");
  resumed.lock();
});

test("a corrupted encrypted draft locks the vault and is never replaced with an empty value", async () => {
  const a = await open(1);
  a.storage.setItem("fixture", "draft");
  const saved = localStorage.getItem(a.rawKey)!;
  const corrupted = (saved.startsWith("A") ? "B" : "A") + saved.slice(1);
  localStorage.setItem(a.rawKey, corrupted);
  const blocked = jest.fn();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  window.addEventListener(a.LOCK_EVENT, blocked);
  try {
    const view = a.mount();
    expect(blocked).toHaveBeenCalledTimes(1);
    expect(view.result.current[0]).toBe("");
    window.dispatchEvent(new Event("nc-save-draft"));
    view.unmount();
    expect(localStorage.getItem(a.rawKey)).toBe(corrupted);
    expect(warn.mock.calls).toEqual([["[Draft] read failed"]]);
  } finally {
    warn.mockRestore();
    window.removeEventListener(a.LOCK_EVENT, blocked);
  }
});
