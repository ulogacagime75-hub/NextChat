// A locked document never receives another vault key. A successful probe
// only permits a fresh page to run the full session + writer-lock checks.
export class TemporaryFailure extends Error {}

export function recoverSession(
  probe: () => Promise<boolean>,
  current: () => boolean,
  reopen: () => void,
  status: (text: string) => void,
) {
  let stopped = false,
    running = false,
    attempts = 0,
    generation = 0;
  const online = () => navigator.onLine !== false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener("online", schedule);
    document.removeEventListener("visibilitychange", schedule);
  };
  function finish() {
    if (stopped) return;
    stop();
    status("未能确认原账号。请检查网络或站点访问权限，再点重新检查。");
  }
  async function run() {
    timer = undefined;
    if (stopped || running || document.hidden) return;
    if (!online()) return schedule();
    const started = generation;
    running = true;
    attempts++;
    try {
      if (!current() || !(await probe())) return finish();
      if (stopped) return;
      if (!current()) return finish();
      if (started === generation && !document.hidden && online()) {
        stop();
        reopen();
        return;
      }
    } catch (error) {
      if (!(error instanceof TemporaryFailure)) return finish();
    } finally {
      running = false;
    }
    schedule();
  }
  function schedule() {
    if (document.hidden) generation++;
    if (stopped || running) return;
    clearTimeout(timer);
    if (attempts >= 2) return finish();
    if (document.hidden) return;
    if (!online()) {
      status("当前离线。联网后会自动验证账号。");
      return;
    }
    status("连接暂时中断，正在重新验证账号。聊天记录仍受保护。");
    timer = setTimeout(run, attempts === 0 ? 1000 : 3000);
  }
  window.addEventListener("online", schedule);
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return stop;
}
