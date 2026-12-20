import { useEffect, type RefObject } from "react";

// A ChatView is keyed by conversation. Its position is deliberately kept in
// memory only and never restored onto another account or another chat.
export function useChatPosition(ref: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let saved:
      | { node: HTMLDivElement; top: number; bottom: boolean }
      | undefined;
    function remember() {
      const node = ref.current;
      if (!node || saved || !document.body.inert) return;
      saved = {
        node,
        top: node.scrollTop,
        bottom: node.scrollHeight - node.clientHeight - node.scrollTop <= 4,
      };
    }
    function restore() {
      const last = saved;
      saved = undefined;
      if (!last || last.node !== ref.current) return;
      const { node, top, bottom } = last;
      node.scrollTop = bottom ? node.scrollHeight : top;
    }
    window.addEventListener("nc-save-draft", remember);
    window.addEventListener("nc-account-ready", restore);
    return () => {
      window.removeEventListener("nc-save-draft", remember);
      window.removeEventListener("nc-account-ready", restore);
    };
  }, [ref]);
}
