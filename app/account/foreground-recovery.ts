import styles from "./gate.module.scss";

// Only armed while a required signal is missing. A queued frame normally runs
// just before the first foreground paint. A low-frequency timer covers a
// dropped/early frame and reconnection without an "online" event. Neither
// callback grants access or makes requests while the page is hidden.
export function wakeWhen(ready: () => boolean, resume: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  function stop() {
    clearTimeout(timer);
    timer = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }
  function check() {
    if (!ready()) return false;
    stop();
    resume();
    return true;
  }
  function wait(delay = 750) {
    // A new early focus/resume starts a short wait again, even after an
    // overnight suspension. Never keep waking a sleeping phone every second.
    if (delay === 750) stop();
    if (document.hidden && frame === undefined)
      frame = requestAnimationFrame(() => {
        frame = undefined;
        check();
      });
    timer = setTimeout(() => {
      timer = undefined;
      if (!check()) wait(Math.min(document.hidden ? 120000 : 60000, delay * 2));
    }, delay);
  }
  return { wait, stop };
}

// A modal in the browser top layer remains operable when body is inert and
// transparent. Never put account details or a private chat element in it.
export function recoveryPrompt(recover: () => void) {
  let dialog: HTMLDialogElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  function stop() {
    clearTimeout(timer);
    timer = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    dialog?.remove();
    dialog = undefined;
  }
  function wait() {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      // Don't open a modal or move focus in a background tab. If the browser
      // paints while still reporting hidden, offer a safe manual path.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        dialog = document.createElement("dialog");
        dialog.className = styles.recovery;
        dialog.setAttribute("aria-label", "恢复私人空间");
        dialog.textContent = "正在恢复私人空间。若等待过久，可以重新检查。";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "重新检查";
        retry.onclick = recover;
        dialog.append(retry);
        dialog.oncancel = (event) => event.preventDefault();
        document.body.append(dialog);
        try {
          dialog.showModal();
        } catch {
          // Legacy engines without a modal top layer cannot escape inert.
          stop();
          if (!document.hidden) recover();
        }
      });
    }, 3500);
  }
  return {
    wait,
    stop,
    owns: (event: Event) =>
      event.target instanceof Node && dialog?.contains(event.target),
  };
}
