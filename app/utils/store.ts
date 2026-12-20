import { create } from "zustand";
import { LOCK_EVENT, lock } from "../account/vault";
import { combine, persist, createJSONStorage } from "zustand/middleware";
import { Updater } from "../typing";
import { deepClone } from "./clone";
import { indexedDBStorage } from "@/app/utils/indexedDB-storage";

type SecondParam<T> = T extends (
  _f: infer _F,
  _s: infer S,
  ...args: infer _U
) => any
  ? S
  : never;

type MakeUpdater<T> = {
  lastUpdateTime: number;
  _hasHydrated: boolean;

  markUpdate: () => void;
  update: Updater<T>;
  setHasHydrated: (state: boolean) => void;
};

type SetStoreState<T> = (
  partial: T | Partial<T> | ((state: T) => T | Partial<T>),
  replace?: boolean | undefined,
) => void;

export function createPersistStore<T extends object, M>(
  state: T,
  methods: (
    set: SetStoreState<T & MakeUpdater<T>>,
    get: () => T & MakeUpdater<T>,
    setView: (update: Partial<T>) => void,
  ) => M,
  persistOptions: SecondParam<typeof persist<T & M & MakeUpdater<T>>>,
  { readOnlyRestore = false } = {},
) {
  const storage = createJSONStorage<T & M & MakeUpdater<T>>(
    () => indexedDBStorage,
  )!;
  persistOptions.storage = storage;
  let restored = false;
  if (readOnlyRestore) {
    // Zustand 4 persists again during rehydration. Do not serialize an
    // unchanged transcript, or publish its stale "hydrated" flag early.
    persistOptions.storage = {
      ...storage,
      async getItem(name) {
        const record = await storage.getItem(name);
        restored =
          !!record &&
          record.version === (persistOptions.version ?? 0) &&
          record.state._hasHydrated === true;
        if (record) record.state._hasHydrated = false;
        return record;
      },
      setItem(name, record) {
        if (record.state._hasHydrated) return storage.setItem(name, record);
      },
    };
  }
  const oldOonRehydrateStorage = persistOptions?.onRehydrateStorage;
  persistOptions.onRehydrateStorage = (state) => {
    oldOonRehydrateStorage?.(state);
    return (_loaded, error) => {
      // Never persist an empty default over unreadable encrypted state.
      if (error || !_loaded) {
        lock();
        if (typeof window !== "undefined")
          window.dispatchEvent(new Event(LOCK_EVENT));
        return;
      }
      if (restored) {
        setView({ _hasHydrated: true } as Partial<T & MakeUpdater<T>>);
      } else {
        // New and migrated stores still need a durable initial snapshot.
        state.setHasHydrated(true);
      }
    };
  };

  // Give navigation a non-persisting setter. Zustand persist serializes the
  // entire snapshot even when the only change is the selected row.
  let setView: (update: Partial<T>) => void;
  const persisted = persist(
    combine(
      {
        ...state,
        lastUpdateTime: 0,
        _hasHydrated: false,
      },
      (set, get) => {
        return {
          ...methods(set, get as any, (update) => setView(update)),

          markUpdate() {
            set({ lastUpdateTime: Date.now() } as Partial<
              T & M & MakeUpdater<T>
            >);
          },
          update(updater) {
            const state = deepClone(get());
            updater(state);
            set({
              ...state,
              lastUpdateTime: Date.now(),
            });
          },
          setHasHydrated: (state: boolean) => {
            set({ _hasHydrated: state } as Partial<T & M & MakeUpdater<T>>);
          },
        } as M & MakeUpdater<T>;
      },
    ),
    persistOptions as any,
  );
  const initialize: typeof persisted = (set, get, api) => {
    setView = (update) => set(update as Partial<ReturnType<typeof get>>);
    return persisted(set, get, api);
  };
  return create(initialize);
}
