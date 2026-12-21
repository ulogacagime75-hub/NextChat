import { SyncError, SyncPaused, SyncThrottled } from "./cloud";

export type Progress = {
  message: string;
  busy: boolean;
  pending: boolean;
  paused?: boolean;
  delayed?: boolean;
};
export type Outcome = {
  conflicts: number;
  skipped: number;
  manual: boolean;
  changed: boolean;
};
export function scheduleCloud(
  run: (manualId?: string) => Promise<Outcome>,
  report: (progress: Progress) => void,
  online: () => boolean,
  recheck: (siteBlocked: boolean) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0,
    paused = false,
    busy = false,
    stopped = false,
    unverified = true,
    pending = false,
    failures = 0,
    siteFailures = 0,
    sitePending = false,
    notBefore = 0,
    autoRetryAt = 0;
  const status = (message: string, dirty = true) => {
    unverified = dirty;
    if (!stopped)
      report({
        message,
        busy,
        pending: dirty,
        paused,
        delayed: (failures >= 3 || siteFailures > 1) && !busy,
      });
  };
  const schedule = (delay: number) => {
    if (stopped || paused) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => void start(),
      Math.min(
        2147483647,
        Math.max(delay, Math.max(notBefore, autoRetryAt) - Date.now()),
      ),
    );
  };
  const backoff = () => Math.min(120000, 3000 * 2 ** Math.min(failures++, 6));
  // History/preview requests must obey the same denial and cooldown policy.
  function handleFailure(error: unknown, delay: number) {
    const code = error instanceof SyncError ? error.status : 0;
    if (code === 401 || code === 403) {
      // A wake after revalidation must not create a denial/recheck loop.
      notBefore = Math.max(notBefore, Date.now() + delay);
      recheck(false);
    }
    if (code === 429) {
      const retry = error instanceof SyncThrottled ? error.retryMs : 60000;
      notBefore = Math.max(notBefore, Date.now() + retry);
    }
    return code;
  }
  async function read<T>(fn: () => Promise<T>) {
    if (stopped || paused || !online()) throw new SyncPaused();
    if (Date.now() < notBefore) throw new SyncThrottled(notBefore - Date.now());
    const started = generation;
    try {
      const result = await fn();
      if (stopped || generation !== started || !online())
        throw new SyncPaused();
      return result;
    } catch (e) {
      if (stopped || generation !== started) throw new SyncPaused();
      handleFailure(e, 3000);
      throw e;
    }
  }
  async function start(manualId?: string) {
    if (stopped || busy || paused) return;
    const started = generation;
    clearTimeout(timer);
    if (!online()) {
      status("离线，联网后重试");
      schedule(60000);
      return;
    }
    if (Date.now() < notBefore) {
      status("暂缓请求，稍后自动重试");
      schedule(notBefore - Date.now());
      return;
    }
    busy = true;
    pending = false;
    // A routine heads scan is not evidence of unsent edits. Carry the
    // prior result only while clean, until an edit, failure or new result.
    status(
      manualId ? "正在备份" : unverified ? "正在同步" : "正在核对云端版本",
      !!manualId || unverified,
    );
    try {
      const r = await run(manualId);
      if (stopped || started !== generation) return;
      busy = false;
      failures = 0;
      if (!manualId) siteFailures = 0;
      autoRetryAt = 0;
      pending = pending || r.changed;
      const message = r.conflicts
        ? "冲突已保留为两份"
        : manualId && !r.manual
        ? "未创建备份，请检查会话后重试"
        : r.skipped
        ? r.skipped + " 项待核对"
        : pending
        ? "还有更改待同步"
        : r.manual
        ? "手动备份已保存"
        : "文本已同步";
      status(message, pending || r.skipped > 0 || (!!manualId && !r.manual));
      schedule(pending ? 2500 : 90000);
    } catch (e) {
      if (stopped || started !== generation) return;
      busy = false;
      if (e instanceof SyncPaused) {
        status("同步已暂停，本机记录保留");
        // A guard can observe hidden/offline before the browser delivers
        // the event. Recover if that event never comes. A real pause above
        // invalidates the generation and cancels the timer. As always, retry
        // from heads, never replay a write or a manual backup.
        schedule(3000);
        return;
      }
      const delay = backoff();
      const code = handleFailure(e, delay);
      if (stopped || started !== generation) return;
      status(
        code === 409
          ? "版本已变化，正在重新核对"
          : code === 429
          ? "请求频繁，稍后自动重试"
          : code === 413
          ? "存储或单条大小超限"
          : code === 422
          ? "版本校验失败，已保留本机内容"
          : code === 401 || code === 403
          ? "正在重新验证账号"
          : "未完成，稍后自动重试",
      );
      // Spurious foreground signals and typing must not defeat backoff.
      // An explicit retry still respects denial and Retry-After deadlines.
      autoRetryAt =
        Date.now() +
        (code === 409 ? 2000 : code === 422 || code === 413 ? 120000 : delay);
      schedule(0);
    }
  }
  return {
    start,
    read,
    // Apply before generation filtering, including a late response to a
    // cancelled request. Coalesce concurrent challenges, not their deadlines.
    siteBlocked(retryMs: number) {
      notBefore = Math.max(notBefore, Date.now() + retryMs);
      if (sitePending) return;
      sitePending = true;
      const delay = Math.max(backoff(), ++siteFailures > 1 ? 60000 : 0);
      notBefore = Math.max(notBefore, Date.now() + delay);
      recheck(true);
    },
    pause() {
      if (stopped || paused) return;
      generation++;
      paused = true;
      busy = false;
      clearTimeout(timer);
      status("同步已暂停，本机记录保留");
    },
    edit() {
      if (stopped || paused) return;
      pending = true;
      if (busy && !unverified) status("有更改待同步");
      if (!busy) {
        status(online() ? "有更改待同步" : "离线，联网后重试");
        schedule(2500);
      }
    },
    wake() {
      if (stopped) return;
      sitePending = false;
      if (paused) {
        paused = false;
        status(
          siteFailures > 1
            ? "同步接口多次要求站点验证，稍后自动重试"
            : "等待同步",
        );
      }
      if (busy) return;
      schedule(200);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
