import { SyncError, SyncPaused, SyncThrottled } from "./cloud";

export type Progress = {
  message: string;
  busy: boolean;
  pending: boolean;
  paused?: boolean;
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
  recheck: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0,
    paused = false,
    busy = false,
    stopped = false,
    pending = false,
    failures = 0,
    notBefore = 0;
  const status = (message: string, dirty = true) => {
    if (!stopped) report({ message, busy, pending: dirty, paused });
  };
  const schedule = (delay: number) => {
    if (stopped || paused) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => void start(),
      Math.min(2147483647, Math.max(delay, notBefore - Date.now())),
    );
  };
  // History/preview requests must obey the same denial and cooldown policy.
  function handleFailure(error: unknown, delay: number) {
    const code = error instanceof SyncError ? error.status : 0;
    if (code === 401 || code === 403) {
      // A wake after revalidation must not create a denial/recheck loop.
      notBefore = Math.max(notBefore, Date.now() + delay);
      recheck();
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
    status(manualId ? "正在备份" : "正在同步");
    try {
      const r = await run(manualId);
      if (stopped || started !== generation) return;
      busy = false;
      failures = 0;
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
        return;
      }
      const delay = Math.min(120000, 3000 * 2 ** Math.min(failures++, 6));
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
      schedule(
        code === 409 ? 2000 : code === 422 || code === 413 ? 120000 : delay,
      );
    }
  }
  return {
    start,
    read,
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
      if (!busy) {
        status(online() ? "有更改待同步" : "离线，联网后重试");
        schedule(2500);
      }
    },
    wake() {
      if (stopped) return;
      if (paused) {
        paused = false;
        status("等待同步");
      }
      if (busy) {
        pending = true;
        return;
      }
      schedule(200);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
