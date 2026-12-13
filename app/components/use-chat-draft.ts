import { useEffect, useRef, useState } from "react";

// ChatView is keyed by session ID. Loading must never consume an existing draft.
export function useChatDraft(
  key: string,
  storage: Pick<Storage, "getItem" | "setItem">,
) {
  const [text, setText] = useState(() => {
    try {
      return storage.getItem(key) ?? "";
    } catch {
      console.warn("[Draft] read failed");
      return "";
    }
  });
  const saved = useRef(text);
  const latest = useRef(text);
  useEffect(() => {
    latest.current = text;
  }, [text]);

  useEffect(() => {
    function save() {
      if (latest.current === saved.current) return;
      try {
        storage.setItem(key, latest.current);
        saved.current = latest.current;
      } catch {
        console.warn("[Draft] save failed");
      }
    }
    window.addEventListener("pagehide", save);
    window.addEventListener("nc-save-draft", save);
    return () => {
      window.removeEventListener("pagehide", save);
      window.removeEventListener("nc-save-draft", save);
      save();
    };
  }, [key, storage]);

  return [text, setText] as const;
}
