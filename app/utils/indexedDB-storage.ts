import type { StateStorage } from "zustand/middleware";
import { privateRecords } from "../account/vault";

// Deliberately no fallback to legacy IndexedDB or localStorage.
export const indexedDBStorage = {
  async getItem(name: string) {
    return (await privateRecords()?.read("store:" + name)) ?? null;
  },
  async setItem(name: string, value: string) {
    if (!JSON.parse(value)?.state?._hasHydrated) return;
    await privateRecords()?.write("store:" + name, value);
  },
  async removeItem(name: string) {
    await privateRecords()?.remove("store:" + name);
  },
  async clear() {
    await privateRecords()?.clear();
  },
} satisfies StateStorage & { clear(): Promise<void> };
