// Independent React roots live outside AccountGate. Invalidate their handles
// synchronously, including callbacks queued before the account was locked.
let active = false;
let generation = 0;
const cleanups = new Set<() => void>();
export function activatePrivateUI() {
  active = true;
}
export function privateUIOpen() {
  return active && !document.body.inert && !document.hidden;
}
// A permission prompt can finish after logout, even in an active new view.
export function privateTask() {
  const started = generation;
  return () => started === generation && privateUIOpen();
}
export function ownPrivateUI(cleanup: () => void) {
  if (!active) {
    cleanup();
    return () => {};
  }
  cleanups.add(cleanup);
  return () => {
    cleanups.delete(cleanup);
  };
}
export function discardPrivateUI() {
  generation++;
  active = false;
  for (const cleanup of [...cleanups]) {
    cleanups.delete(cleanup);
    try {
      cleanup();
    } catch {
      /* One failing view must not retain the rest. */
    }
  }
  // Textarea measurement mirrors the current draft in an offscreen element.
  for (const id of ["__measure", "__single_measure"]) {
    const mirror = document.getElementById(id);
    if (mirror) {
      mirror.textContent = "";
      mirror.remove();
    }
  }
  // Native dialogs may still be in the browser top layer until Home unmounts.
  document
    .querySelectorAll<HTMLDialogElement>("dialog[open]")
    .forEach((dialog) => {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute("open");
      }
    });
}
