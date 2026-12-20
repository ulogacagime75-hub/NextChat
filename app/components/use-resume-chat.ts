import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { viewStorage } from "../account/vault";
import { Path } from "../constant";

// Only a fresh bare URL can resume the previous chat. Explicit routes and
// back/forward navigation (including a return to the list) always win.
export function useResumeChat() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const first = useRef(true);
  useEffect(() => {
    const view = viewStorage();
    if (first.current) {
      first.current = false;
      const entry = performance.getEntriesByType?.("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      if (
        !window.location.hash &&
        pathname === Path.Home &&
        entry?.type !== "back_forward" &&
        view?.read("screen") === Path.Chat
      ) {
        navigate(Path.Chat, { replace: true });
        return;
      }
    }
    view?.write("screen", pathname === Path.Chat ? Path.Chat : Path.Home);
  }, [pathname, navigate]);
}
