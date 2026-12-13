import { accountStorage as safeLocalStorage } from "@/app/account/vault";
import "fake-indexeddb/auto";
import { TextEncoder, TextDecoder } from "node:util";
import { unlock } from "../app/account/vault";

describe("safeLocalStorage", () => {
  Object.assign(globalThis, { TextEncoder, TextDecoder });
  const guest = safeLocalStorage();
  const id = "00000000-0000-4000-8000-000000000001";
  unlock({ id, email: "a@example.invalid", vault: "12".repeat(32) });
  const storage = safeLocalStorage();

  test("a guest cannot load or change legacy and private values", () => {
    localStorage.setItem("draft", "legacy");
    storage.setItem("draft", "private");
    expect(guest.getItem("draft")).toBeNull();
    guest.setItem("draft", "other");
    guest.clear();
    expect(storage.getItem("draft")).toBe("private");
    expect(localStorage.getItem("nc:v1:" + id + ":draft")).not.toContain(
      "private",
    );
    storage.clear();
    expect(localStorage.getItem("draft")).toBe("legacy");
  });

  beforeEach(() => {
    storage.clear();
  });

  test("stores and retrieves a value by key", () => {
    storage.setItem("token", "abc123");
    expect(storage.getItem("token")).toBe("abc123");
  });

  test("returns null for a key that was never set", () => {
    expect(storage.getItem("missing")).toBeNull();
  });

  test("removes a single item without touching the others", () => {
    storage.setItem("a", "1");
    storage.setItem("b", "2");
    storage.removeItem("a");
    expect(storage.getItem("a")).toBeNull();
    expect(storage.getItem("b")).toBe("2");
  });

  test("clear() empties the active account", () => {
    storage.setItem("a", "1");
    storage.setItem("b", "2");
    storage.clear();
    expect(storage.getItem("a")).toBeNull();
    expect(storage.getItem("b")).toBeNull();
  });

  test("overwrites the value when the same key is set twice", () => {
    storage.setItem("k", "first");
    storage.setItem("k", "second");
    expect(storage.getItem("k")).toBe("second");
  });
});
