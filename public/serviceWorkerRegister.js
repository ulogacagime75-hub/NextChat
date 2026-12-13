// New images use NextChat's inline path, encrypted with the session in IndexedDB.
window._SW_ENABLED = false;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/serviceWorker.js", {updateViaCache:"none"})
    .catch(() => console.warn("[Storage] Worker unavailable"));
}
