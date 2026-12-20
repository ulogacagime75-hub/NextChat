export class TemporaryFailure extends Error {}

// Only a fresh session response for the current foreground interval
// can resume the existing writer. A terminal lock is never reversible.
export function recoverSession<T>(
  probe: () => Promise<T | false>,
  current: () => boolean,
  reopen: (verified: T) => void,
  status: (text: string) => void,
  failed: () => void,
) {
  let stopped = false,
    running = false,
    attempts = 0,
    generation = 0;
  const online = () => navigator.onLine !== false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expires = Date.now() + 180000;
  const deadline = setTimeout(finish, 180000);
  const stop = () => {
    clearTimeout(deadline);
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener("online", schedule);
    window.removeEventListener("offline", schedule);
    document.removeEventListener("visibilitychange", schedule);
  };
  function finish() {
    if (stopped) return;
    stop();
    failed();
  }
  async function run() {
    timer = undefined;
    if (stopped || running || document.hidden) return;
    if (!online()) return schedule();
    const started = generation;
    running = true;
    attempts++;
    try {
      if (!current() || Date.now() >= expires) return finish();
      const verified = await probe();
      if (!verified) return finish();
      if (stopped) return;
      if (!current() || Date.now() >= expires) return finish();
      if (started === generation && !document.hidden && online()) {
        reopen(verified);
        stop();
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
    if (attempts >= 2 || Date.now() >= expires) return finish();
    if (document.hidden) return;
    if (!online()) {
      status("已离线，正在等待网络恢复");
      return;
    }
    status("网络恢复中，正在验证身份…");
    timer = setTimeout(run, attempts === 0 ? 1000 : 3000);
  }
  window.addEventListener("online", schedule);
  window.addEventListener("offline", schedule);
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return stop;
}
