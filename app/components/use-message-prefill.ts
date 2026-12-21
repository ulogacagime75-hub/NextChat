import { useLayoutEffect, useRef, type RefObject } from "react";
import { showConfirm } from "./ui-lib";

// The composer already clamps to 20 rows. For an explicit multiline draft
// that fills them, avoid building another DOM copy of the entire transcript.
export function fillsComposer(text: string) {
  let at = -1;
  for (let lines = 1; lines < 20; lines++) {
    at = text.indexOf("\n", at + 1);
    if (at < 0) return false;
  }
  return true;
}

function message(target: EventTarget | null) {
  return target instanceof Element && !target.closest("a,button,[inert]")
    ? target.closest(".markdown-body,[data-reader-raw='1']")
    : null;
}

export function useMessagePrefill(
  enabled: boolean,
  input: RefObject<HTMLTextAreaElement | null>,
  setDraft: (text: string) => void,
) {
  // Chromium can emit a dblclick on the *new* element after the first tap
  // navigates away from the list. Trust a pair only within one message.
  const first = useRef(new WeakSet<Element>());
  const epoch = useRef(0);
  useLayoutEffect(() => {
    if (!enabled) return;
    function reset() {
      first.current = new WeakSet();
    }
    function invalidate() {
      reset();
      epoch.current++;
    }
    function remember(event: MouseEvent) {
      const node = message(event.target);
      if (event.detail === 2 && node && first.current.has(node)) return;
      reset();
      if (
        event.detail === 1 &&
        node &&
        !document.hidden &&
        !document.body.inert
      )
        first.current.add(node);
    }
    document.addEventListener("click", remember, true);
    window.addEventListener("nc-save-draft", invalidate);
    window.addEventListener("pagehide", invalidate);
    window.addEventListener("hashchange", invalidate);
    return () => {
      invalidate();
      document.removeEventListener("click", remember, true);
      window.removeEventListener("nc-save-draft", invalidate);
      window.removeEventListener("pagehide", invalidate);
      window.removeEventListener("hashchange", invalidate);
    };
  }, [enabled]);

  return async (target: EventTarget, text: string) => {
    const node = message(target);
    const editor = input.current;
    const pair = first.current;
    if (!enabled || !editor || !node || !pair.delete(node) || !text) return;
    const draft = editor.value;
    const current = epoch.current;
    const active = () =>
      current === epoch.current &&
      !document.hidden &&
      !document.body.inert &&
      !editor.closest("[inert]") &&
      node.isConnected &&
      editor.isConnected &&
      input.current === editor &&
      editor.value === draft;
    if (draft === text || !active()) return;
    if (draft && !(await showConfirm("用这条消息的全文替换当前未发送的草稿？")))
      return;
    if (active()) setDraft(text);
  };
}
