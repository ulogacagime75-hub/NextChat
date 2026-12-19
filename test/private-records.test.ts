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
