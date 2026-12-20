import { promisifyRequest, type UseStore } from "idb-keyval";

// Same database and object store as idb-keyval.createStore. Mobile browsers
// may discard a connection while the document and its Web Lock survive.
export function privateStore(name: string) {
  let closed = false;
  function open(first: boolean) {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => {
      // A reconnect must never replace a missing database with empty data.
      if (first && !closed) request.result.createObjectStore("private");
      else request.transaction?.abort();
    };
    return promisifyRequest<IDBDatabase>(request).then((db) => {
      if (closed) db.close();
      db.onversionchange = () => db.close();
      return db;
    });
  }

  let pending: Promise<IDBDatabase> | undefined;
  const store: UseStore = async (mode, run) => {
    if (closed) throw Error("Locked");
    const initial = (pending ??= open(true));
    let db = await initial;
    if (closed) throw Error("Locked");
    let tx: IDBTransaction;
    try {
      tx = db.transaction("private", mode);
    } catch (error) {
      // Retry only before a transaction exists. Never replay a put, an
      // aborted transaction, or a failed decryption. Share concurrent opens.
      if (
        !(error instanceof DOMException) ||
        error.name !== "InvalidStateError"
      )
        throw error;
      if (pending === initial) pending = open(false);
      db = await pending;
      if (closed) throw Error("Locked");
      tx = db.transaction("private", mode);
    }
    return run(tx.objectStore("private"));
  };
  return {
    store,
    close() {
      closed = true;
      void pending?.then(
        (db) => db.close(),
        () => {},
      );
    },
  };
}
