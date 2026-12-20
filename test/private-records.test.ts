/** @jest-environment node */
import { jest } from "@jest/globals";
import "fake-indexeddb/auto";
import { createStore, get, set } from "idb-keyval";

const testUser = (i: number) => ({
  id: "00000000-0000-4000-8000-00000000000" + i,
  email: i + "@example.invalid",
  vault: String(i).repeat(64),
});
async function open(i: number) {
  jest.resetModules();
  const vault = await import("../app/account/vault");
  const scope = await import("../app/account/scope");
  const { indexedDBStorage: storage } = await import(
    "../app/utils/indexedDB-storage"
  );
  vault.unlock(testUser(i));
  return { vault, scope, storage };
}
test("A/B sessions and queue survive switches without touching the legacy DB", async () => {
  const legacy = createStore("keyval-store", "keyval");
  const name = "chat-next-web-store";
  const fixture = (i: number) =>
    JSON.stringify({ state: { _hasHydrated: true, topic: "private-" + i } });
  await set(name, "legacy", legacy);
  const a = await open(1);
  expect(await a.storage.getItem(name)).toBeNull();
  await a.storage.setItem(name, fixture(1));
  await a.scope.savePendingIds(["id-a"]);
  const raw = await get<Uint8Array>(
    "store:" + name,
    createStore("nc:v1:" + testUser(1).id + ":data", "private"),
  );
  expect(raw).toBeInstanceOf(Uint8Array);
  expect(new TextDecoder().decode(raw)).not.toContain("private-1");
  a.vault.lock();
  expect(await a.storage.getItem(name)).toBeNull();
  expect(() => a.vault.unlock(testUser(2))).toThrow();
  const b = await open(2);
  expect(await b.storage.getItem(name)).toBeNull();
  expect(await b.scope.pendingIds()).toEqual([]);
  await b.storage.setItem(name, fixture(2));
  await b.scope.savePendingIds(["id-b"]);
  await a.storage.setItem(name, fixture(3));
  expect(await b.storage.getItem(name)).toBe(fixture(2));
  expect(await b.scope.pendingIds()).toEqual(["id-b"]);
  await b.storage.clear();
  expect(await b.scope.pendingIds()).toEqual([]);
  b.vault.lock();
  const restored = await open(1);
  expect(await restored.storage.getItem(name)).toBe(fixture(1));
  expect(await restored.scope.pendingIds()).toEqual(["id-a"]);
  expect(await get(name, legacy)).toBe("legacy");
  restored.vault.lock();
});
test("invalid persisted JSON cannot trigger a write of empty defaults", async () => {
  const a = await open(4);
  const key = "store:broken";
  await a.vault.privateRecords()!.write(key, "not-valid-json");
  const { createPersistStore } = await import("../app/utils/store");
  const store = createPersistStore({ sessions: [] as string[] }, () => ({}), {
    name: "broken",
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(store.getState()._hasHydrated).toBe(false);
  const reopened = await open(4);
  expect(await reopened.vault.privateRecords()!.read(key)).toBe(
    "not-valid-json",
  );
  reopened.vault.lock();
});

test("mobile connection loss reopens once, preserving order and ciphertext", async () => {
  const { privateStore } = await import("../app/account/private-db");
  const { store, close } = privateStore("fixture-reconnect");
  try {
    await set("snapshot", "old", store);
    const connection = await store("readonly", (os) => os.transaction.db);
    connection.close();
    const spy = jest.spyOn(indexedDB, "open");
    try {
      const previous = get("snapshot", store);
      await Promise.all([
        set("snapshot", "edit1", store),
        set("snapshot", "edit2", store),
      ]);
      expect(await previous).toBe("old");
      expect(await get("snapshot", store)).toBe("edit2");
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith("fixture-reconnect");
    } finally {
      spy.mockRestore();
    }
  } finally {
    close();
  }
});

test("reconnect never retries a started operation or creates a replacement database", async () => {
  const { privateStore } = await import("../app/account/private-db");
  const name = "fixture-eviction";
  const { store, close } = privateStore(name);
  const started = jest.fn(() => {
    throw new DOMException("inside callback", "InvalidStateError");
  });
  await expect(store("readwrite", started)).rejects.toThrow("inside callback");
  expect(started).toHaveBeenCalledTimes(1);
  const connection = await store("readonly", (os) => os.transaction.db);
  connection.close();
  // Only an isolated fake IndexedDB fixture in this Node process.
  const { promisifyRequest } = await import("idb-keyval");
  await promisifyRequest(indexedDB.deleteDatabase(name));
  await expect(set("snapshot", "must not write", store)).rejects.toBeDefined();
  expect((await indexedDB.databases()).some((db) => db.name === name)).toBe(
    false,
  );
  close();
});

test("vault closes on corrupt local ciphertext and never rewrites the record", async () => {
  const user = testUser(6);
  const a = await open(6);
  const raw = createStore("nc:v1:" + user.id + ":data", "private");
  const damaged = new Uint8Array(64).fill(7);
  await set("store:fixture", damaged, raw);
  await expect(a.storage.getItem("fixture")).rejects.toThrow(
    "Private storage unavailable",
  );
  await a.storage.setItem(
    "fixture",
    JSON.stringify({ state: { _hasHydrated: true } }),
  );
  expect(await get("store:fixture", raw)).toEqual(damaged);
});

test("locking while a connection is reopening prevents a queued write", async () => {
  const { privateStore } = await import("../app/account/private-db");
  const { store, close } = privateStore("fixture-close");
  const connection = await store("readonly", (os) => os.transaction.db);
  connection.close();
  const write = jest.fn();
  const queued = store("readwrite", write);
  await Promise.resolve();
  close();
  await expect(queued).rejects.toThrow("Locked");
  expect(write).not.toHaveBeenCalled();
});
