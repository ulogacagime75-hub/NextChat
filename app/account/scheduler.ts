import { SyncError } from "./cloud";

export type Progress = { message: string; busy: boolean; pending: boolean };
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
  let busy = false,
    stopped = false,
    pending = false,
    failures = 0,
    notBefore = 0;
  const status = (message: string, dirty = true) => {
    if (!stopped) report({ message, busy, pending: dirty });
  };
  const schedule = (delay: number) => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => void start(),
      Math.max(delay, notBefore - Date.now()),
    );
  };
  async function start(manualId?: string) {
    if (stopped || busy) return;
    clearTimeout(timer);
    if (!online()) {
      status("离线，联网后重试");
      schedule(60000);
      return;
    }
    if (Date.now() < notBefore) {
      status("请求频繁，稍后自动重试");
      schedule(60000);
      return;
    }
    busy = true;
    pending = false;
    status(manualId ? "正在备份" : "正在同步");
    try {
      const r = await run(manualId);
      if (stopped) return;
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
      if (stopped) return;
      busy = false;
      const code = e instanceof SyncError ? e.status : 0;
      const delay = Math.min(120000, 3000 * 2 ** Math.min(failures++, 6));
      if (code === 401 || code === 403) {
        // The account-ready event must not turn a persistent denial into
        // a check -> immediate sync -> denial loop.
        notBefore = Date.now() + delay;
        recheck();
      }
      if (code === 429) notBefore = Date.now() + 60000;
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
    edit() {
      if (stopped) return;
      pending = true;
      if (!busy) {
        status(online() ? "有更改待同步" : "离线，联网后重试");
        schedule(2500);
      }
    },
    wake() {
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
