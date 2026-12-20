import { tagFor } from "./chunks";
import { hash } from "../utils/hmac";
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
  const owner = identity.id;
  const enabled = !!identity.cloud;
  const prefix = "nc:v1:" + owner + ":";
  const key = hexToBytes(identity.vault);
  const { store: db, close: disconnect } = privateStore(prefix + "data");
  const encoder = new TextEncoder();
  let locked = false;
  // A temporary outage must erase the working key too. Keep only a
  // domain-separated authentication tag so a different key cannot resume
  // this in-memory store or overwrite the user's existing ciphertext.
  let pending: Promise<void> | undefined;
  let release: (() => void) | undefined;
  function settle() {
    pending = undefined;
    release?.();
    release = undefined;
  }
  function pause() {
    if (locked || pending) throw Error("Locked");
    const proof = seal("resume:v1", "");
    key.fill(0);
    const wait = new Promise<void>((done) => {
      release = done;
    });
    pending = wait;
    return (next: Identity) => {
      if (locked || pending !== wait) throw Error("Locked");
      if (
        next.id !== owner ||
        !!next.cloud !== enabled ||
        typeof next.vault !== "string" ||
        !/^[a-f0-9]{64}$/i.test(next.vault)
      )
        return fail();
      const bytes = hexToBytes(next.vault);
      try {
        key.set(bytes);
        xchacha20poly1305(
          key,
          proof.subarray(0, 24),
          encoder.encode(prefix + "resume:v1"),
        ).decrypt(proof.subarray(24));
      } catch {
        return fail();
      } finally {
        bytes.fill(0);
      }
      settle();
    };
  }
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
    settle();
    disconnect();
  }
  function seal(name: string, text: string) {
    if (locked || pending) throw Error("Locked");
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
    if (locked || pending) throw Error("Locked");
    const decrypted = xchacha20poly1305(
      key,
      data.subarray(0, 24),
      encoder.encode(prefix + name),
    ).decrypt(data.subarray(24));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      decrypted,
    );
  }
  // Optional navigation metadata has its own authenticated domain. A failed
  // bookmark cannot invalidate the separately authenticated chat or draft.
  const viewPrefix = prefix + "view:v1:";
  // Keep opaque session/message IDs out of the storage key list too.
  const viewKey = (name: string) => viewPrefix + hash(viewPrefix + name);
  const view = {
    read(name: string) {
      if (locked || pending) return null;
      try {
        const data = window.localStorage.getItem(viewKey(name));
        return data === null
          ? null
          : open(
              "view:v1:" + name,
              Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
            );
      } catch {
        return null;
      }
    },
    write(name: string, text: string) {
      if (locked || pending) return false;
      try {
        // Internal callers only save a small cursor, never any message text.
        const bytes = seal("view:v1:" + name, text);
        window.localStorage.setItem(
          viewKey(name),
          btoa(String.fromCharCode(...bytes)),
        );
        return true;
      } catch {
        return false;
      }
    },
  };
  const local = {
    getItem(name: string) {
      if (locked || pending) return null;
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
      if (locked || pending) return;
      try {
        const bytes = seal("local:" + name, value);
        let str = "";
        for (let i = 0; i < bytes.length; i += 8192)
          str += String.fromCharCode(...bytes.subarray(i, i + 8192));
        try {
          window.localStorage.setItem(prefix + name, btoa(str));
        } catch (error) {
          // A full optional cache must not crowd out an actual draft.
          if (
            !(
              error instanceof DOMException &&
              error.name === "QuotaExceededError"
            )
          )
            throw error;
          for (const key of Object.keys(window.localStorage))
            if (key.startsWith(viewPrefix)) window.localStorage.removeItem(key);
          window.localStorage.setItem(prefix + name, btoa(str));
        }
      } catch {
        fail();
      }
    },
    removeItem(name: string) {
      if (!locked && !pending) window.localStorage.removeItem(prefix + name);
    },
    clear() {
      if (locked || pending) return;
      for (const name of Object.keys(window.localStorage))
        if (name.startsWith(prefix)) window.localStorage.removeItem(name);
    },
  };
  const records = {
    async read(name: string) {
      while (pending) await pending;
      if (locked) return null;
      try {
        const value = await get<Uint8Array>(name, db);
        while (pending) await pending;
        if (locked || value === undefined) return null;
        return open("db:" + name, value);
      } catch {
        return fail();
      }
    },
    async write(name: string, value: string) {
      while (pending) await pending;
      if (locked) return;
      try {
        await set(name, seal("db:" + name, value), db);
      } catch {
        fail();
      }
    },
    async remove(name: string) {
      if (!locked && !pending) await del(name, db);
    },
    async clear() {
      if (!locked && !pending) await clear(db);
    },
  };
  // Separate authenticated-data domain from local storage and bind every
  // envelope to the owner, logical session, revision and snapshot type.
  const cloud = enabled
    ? {
        owner,
        async tag(id: string, text: string) {
          if (locked || pending) throw Error("Locked");
          return tagFor(key, owner, id, text);
        },
        active: () => !locked && !pending,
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
  return { local, records, close, cloud, pause, view };
}

// A document can open exactly one vault. Switching always creates a new document.
// Previously captured handlers can only see their original, now locked, vault.
let current: ReturnType<typeof createVault> | undefined;
export function unlock(identity: Identity) {
  if (current) throw Error("Reload to switch accounts");
  current = createVault(identity);
}
export function pauseVault() {
  if (!current) throw Error("Locked");
  return current.pause();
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

export function viewStorage() {
  return current?.view;
}
