import { tagFor } from "./chunks";
import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { hexToBytes } from "@noble/ciphers/utils";
import { get, set, del, clear } from "idb-keyval";
import { privateStore } from "./private-db";

export const LOCK_EVENT = "nc-vault-error";
export const CHANGE_KEY = "nc:account-change:v1";
export type Identity = {
  id: string;
  email: string;
  vault: string;
  cloud?: boolean;
};

function createVault(identity: Identity) {
  if (
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(identity.id) ||
    !/^[\da-f]{64}$/i.test(identity.vault)
  )
    throw Error("Invalid identity");
  const prefix = "nc:v1:" + identity.id + ":";
  const key = hexToBytes(identity.vault);
  const { store: db, close: disconnect } = privateStore(prefix + "data");
  const encoder = new TextEncoder();
  let locked = false;
  function fail(): never {
    if (!locked) {
      close();
      if (typeof window !== "undefined")
        window.dispatchEvent(new Event(LOCK_EVENT));
    }
    throw new Error("Private storage unavailable");
  }
  function close() {
    locked = true;
    key.fill(0);
    disconnect();
  }
  function seal(name: string, text: string) {
    if (locked) throw Error("Locked");
    const nonce = crypto.getRandomValues(new Uint8Array(24));
    const bytes = xchacha20poly1305(
      key,
      nonce,
      encoder.encode(prefix + name),
    ).encrypt(encoder.encode(text));
    const result = new Uint8Array(nonce.length + bytes.length);
    result.set(nonce);
    result.set(bytes, nonce.length);
    return result;
  }
  function open(name: string, data: Uint8Array) {
    if (locked) throw Error("Locked");
    const decrypted = xchacha20poly1305(
      key,
      data.subarray(0, 24),
      encoder.encode(prefix + name),
    ).decrypt(data.subarray(24));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      decrypted,
    );
  }
  const local = {
    getItem(name: string) {
      if (locked) return null;
      try {
        const data = window.localStorage.getItem(prefix + name);
        return data === null
          ? null
          : open(
              "local:" + name,
              Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
            );
      } catch {
        return fail();
      }
    },
    setItem(name: string, value: string) {
      if (locked) return;
      try {
        const bytes = seal("local:" + name, value);
        let str = "";
        for (let i = 0; i < bytes.length; i += 8192)
          str += String.fromCharCode(...bytes.subarray(i, i + 8192));
        window.localStorage.setItem(prefix + name, btoa(str));
      } catch {
        fail();
      }
    },
    removeItem(name: string) {
      if (!locked) window.localStorage.removeItem(prefix + name);
    },
    clear() {
      if (locked) return;
      for (const name of Object.keys(window.localStorage))
        if (name.startsWith(prefix)) window.localStorage.removeItem(name);
    },
  };
  const records = {
    async read(name: string) {
      if (locked) return null;
      try {
        const value = await get<Uint8Array>(name, db);
        if (locked || value === undefined) return null;
        return open("db:" + name, value);
      } catch {
        return fail();
      }
    },
    async write(name: string, value: string) {
      if (locked) return;
      try {
        await set(name, seal("db:" + name, value), db);
      } catch {
        fail();
      }
    },
    async remove(name: string) {
      if (!locked) await del(name, db);
    },
    async clear() {
      if (!locked) await clear(db);
    },
  };
  // Separate authenticated-data domain from local storage and bind every
  // envelope to the owner, logical session, revision and snapshot type.
  const cloud = identity.cloud
    ? {
        owner: identity.id,
        async tag(id: string, text: string) {
          if (locked) throw Error("Locked");
          return tagFor(key, identity.id, id, text);
        },
        active: () => !locked,
        encrypt(label: string, text: string) {
          const bytes = seal("cloud:v1:" + label, text);
          let raw = "";
          for (let i = 0; i < bytes.length; i += 8192)
            raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
          return btoa(raw);
        },
        decrypt(label: string, payload: string) {
          return open(
            "cloud:v1:" + label,
            Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)),
          );
        },
      }
    : undefined;
  return { local, records, close, cloud };
}

// A document can open exactly one vault. Switching always creates a new document.
// Previously captured handlers can only see their original, now locked, vault.
let current: ReturnType<typeof createVault> | undefined;
export function unlock(identity: Identity) {
  if (current) throw Error("Reload to switch accounts");
  current = createVault(identity);
}
export function lock() {
  current?.close();
}
export function privateRecords() {
  return current?.records;
}
export function accountStorage() {
  return (
    current?.local ?? {
      getItem: (_name: string): string | null => null,
      setItem: (_name: string, _value: string) => {},
      removeItem: (_name: string) => {},
      clear: () => {},
    }
  );
}

export function cloudVault() {
  return current?.cloud?.active() ? current.cloud : undefined;
}
