"use client";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createEmptySession, useChatStore } from "../store/chat";
import { accountStorage, cloudVault } from "./vault";
import {
  history,
  keyFor,
  readVersion,
  restored,
  synchronize,
  SyncPaused,
  SyncThrottled,
  transport,
  type TextChat,
  type Transport,
} from "./cloud";
import { scheduleCloud, type Progress } from "./scheduler";
import { traceUI } from "./ui-trace";
import type { Version } from "./protocol";
import { VersionPreview } from "./version-preview";
import styles from "./gate.module.scss";

const consent = "sync-text-opt-in:v1";
const initial = { message: "等待同步", busy: false, pending: true };
type Actions = {
  enabled: boolean;
  toggle: () => void;
  start: (id?: string) => void;
  progress: Progress;
  getHistory: (id: string) => Promise<Version[]>;
  preview: (v: Version) => Promise<TextChat>;
};
const Context = createContext<Actions | null>(null);
export function CloudProvider({ children }: { children: ReactNode }) {
  const [box] = useState(() => cloudVault());
  const ready = useChatStore((s) => s._hasHydrated);
  const [enabled, setEnabled] = useState(
    () => !!box && accountStorage().getItem(consent) === "1",
  );
  const [progress, setProgress] = useState<Progress>(initial);
  const running = useRef<{
    connect: () => Transport;
    runner: ReturnType<typeof scheduleCloud>;
    cancel: () => void;
  } | null>(null);
  useEffect(() => {
    if (!ready || !box || !enabled) return;
    let abort = new AbortController();
    let applying = false;
    let awaitingResult = false;
    let traceRequest = false;
    const unpaused = () => !document.documentElement.dataset.ncPaused;
    // Account readiness, connectivity and a usable foreground can arrive in
    // any order. Retain the grant for this interval until the next pause.
    let granted = unpaused();
    const authorized = () =>
      granted &&
      box.active() &&
      navigator.onLine !== false &&
      !document.hidden &&
      !document.body.inert &&
      unpaused();
    // Capture a separate cancellation scope for each foreground interval.
    // Neither a delayed fetch nor a completed hash may use a newer interval.
    const connect = () => {
      const { signal } = abort;
      const active = () => !signal.aborted && authorized();
      const request = transport(
        box,
        signal,
        () => window.dispatchEvent(new Event("nc-account-revoked")),
        runner.siteBlocked,
      );
      const send: Transport = (op) => {
        if (!active()) throw new SyncPaused();
        if (op.op === "heads" && traceRequest) {
          traceRequest = false;
          traceUI("sync-check");
          return request(op).catch((error) => {
            if (active() && !(error instanceof SyncPaused))
              traceUI("sync-failed");
            throw error;
          });
        }
        return request(op);
      };
      return { active, send };
    };
    const runner: ReturnType<typeof scheduleCloud> = scheduleCloud(
      (id) => {
        const { active, send } = connect();
        return synchronize(
          box,
          send,
          {
            sessions: () => useChatStore.getState().sessions,
            hidden: () => useChatStore.getState().hiddenCloudIds,
            active,
            fresh: createEmptySession,
            apply(sessions) {
              applying = true;
              try {
                useChatStore.setState({ sessions });
              } finally {
                applying = false;
              }
            },
          },
          id,
        );
      },
      (progress) => {
        // Capture at most one outcome per wake, without recording periodic
        // scans, version counts, IDs, payloads or server error details.
        if (
          awaitingResult &&
          !progress.paused &&
          !progress.busy &&
          (!progress.pending || progress.delayed)
        ) {
          awaitingResult = false;
          traceUI(progress.pending ? "sync-delay" : "sync-ok");
        }
        setProgress(progress);
      },
      () => !abort.signal.aborted && authorized(),
      (siteBlocked) =>
        window.dispatchEvent(
          new Event(
            siteBlocked ? "nc-site-access-blocked" : "nc-check-account",
          ),
        ),
    );
    const unsubscribe = useChatStore.subscribe((state, previous) => {
      // Sessions can be mutated in place. Skip only known view-only updates.
      if (applying) return;
      if (
        previous &&
        "viewEpoch" in state &&
        "viewEpoch" in previous &&
        state.viewEpoch !== previous.viewEpoch
      )
        return;
      runner.edit();
    });
    const suspend = () => {
      awaitingResult = false;
      traceRequest = false;
      abort.abort();
      runner.pause();
    };
    const pause = () => {
      granted = false;
      suspend();
    };
    const begin = () => {
      runner.wake();
      traceUI("sync-wake");
      awaitingResult = true;
      traceRequest = true;
    };
    const wake = () => {
      // Consume exactly one aborted interval. Later wake signals must
      // neither schedule a second scan nor disturb in-flight writes.
      if (!abort.signal.aborted || !authorized()) return;
      abort = new AbortController();
      begin();
    };
    const accountReady = () => {
      granted = unpaused();
      wake();
    };
    const visibility = () => {
      if (document.hidden) pause();
      else wake();
    };
    window.addEventListener("nc-account-paused", pause);
    window.addEventListener("nc-account-ready", accountReady);
    window.addEventListener("nc-view-restored", wake);
    window.addEventListener("online", wake);
    window.addEventListener("pagehide", pause);
    window.addEventListener("offline", pause);
    document.addEventListener("visibilitychange", visibility);
    const cancel = () => {
      runner.stop();
      abort.abort();
    };
    running.current = { runner, connect: () => connect().send, cancel };
    if (authorized()) begin();
    else suspend();
    return () => {
      cancel();
      running.current = null;
      unsubscribe();
      window.removeEventListener("nc-account-paused", pause);
      window.removeEventListener("nc-account-ready", accountReady);
      window.removeEventListener("nc-view-restored", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("offline", pause);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [box, ready, enabled]);
  if (!box || !ready) return <>{children}</>;
  const current = () => {
    if (!box.active() || !running.current) throw Error("Locked");
    return running.current;
  };
  const actions: Actions = {
    enabled,
    progress,
    toggle() {
      if (!box.active()) return;
      if (enabled) running.current?.cancel();
      accountStorage().setItem(consent, enabled ? "0" : "1");
      setEnabled(!enabled);
      setProgress(initial);
    },
    start(id) {
      void running.current?.runner.start(id);
    },
    async getHistory(id) {
      const { runner, connect } = current();
      return runner.read(() => history(connect(), id));
    },
    async preview(v) {
      const { runner, connect } = current();
      return runner.read(() => readVersion(box, connect(), v.id, v.rev));
    },
  };
  return <Context.Provider value={actions}>{children}</Context.Provider>;
}

export function CloudControls({ narrow }: { narrow: boolean }) {
  const cloud = useContext(Context);
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [preview, setPreview] = useState<TextChat | null>(null);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!retrying) return;
    const timer = setTimeout(() => setRetrying(false), 3000);
    return () => clearTimeout(timer);
  }, [retrying]);
  const request = useRef(0);
  const selected = useChatStore((s) => s.sessions[s.currentSessionIndex]);
  const hidden = useChatStore((s) => s.hiddenCloudIds);
  if (!cloud || !selected) return null;
  const { enabled, progress } = cloud;
  const title = enabled ? progress.message : "同步未开启";
  const compact = !enabled
    ? "云同步"
    : progress.paused
    ? "已暂停"
    : progress.delayed
    ? "待重试"
    : !progress.pending
    ? "已同步"
    : progress.busy
    ? "同步中"
    : "待同步";
  function clear() {
    request.current++;
    setLoading(false);
    setVersions([]);
    setPreview(null);
    setNotice("");
  }
  async function load<T>(fn: () => Promise<T>, update: (result: T) => void) {
    const seq = ++request.current;
    setLoading(true);
    setPreview(null);
    setNotice("");
    try {
      const result = await fn();
      if (request.current === seq && cloudVault()) update(result);
    } catch (e) {
      if (request.current === seq)
        setNotice(
          e instanceof SyncPaused
            ? "同步已暂停，请恢复后重试。"
            : e instanceof SyncThrottled
            ? "请求暂缓，请稍后重试。"
            : "读取或解密失败，未更改本机记录。",
        );
    } finally {
      if (request.current === seq) setLoading(false);
    }
  }
  function list(id: string) {
    setVersions([]);
    void load(
      () => cloud!.getHistory(id),
      (rows) => {
        setVersions(rows);
        if (!rows.length) setNotice("暂无云端版本。");
      },
    );
  }
  function restore() {
    if (
      !preview ||
      !cloudVault() ||
      !window.confirm("恢复为新会话？原记录保留，副本将参与自动同步。") ||
      !cloudVault() ||
      document.hidden ||
      document.body.inert
    )
      return;
    try {
      const copy = restored(createEmptySession, preview);
      copy.topic = "[恢复副本] " + copy.topic;
      useChatStore.setState((s) => ({
        sessions: [copy, ...s.sessions],
        currentSessionIndex: 0,
      }));
      clear();
      setNotice("已添加恢复副本，原记录保留。");
    } catch {
      setNotice("无法添加副本，请保留原记录并检查本机空间。");
    }
  }
  return (
    <>
      <button
        type="button"
        className={styles.syncButton}
        title={title}
        aria-label={"云同步 · " + title}
        onClick={() => {
          const el = dialog.current;
          if (!el || !cloudVault() || el.open) return;
          if (typeof el.showModal === "function") el.showModal();
          else el.setAttribute("open", "");
        }}
      >
        {narrow
          ? compact
          : progress.busy && !progress.pending
          ? "文本已同步"
          : title}
      </button>
      <dialog
        className={styles.syncPanel}
        ref={dialog}
        onClose={clear}
        aria-label="云同步和版本"
      >
        <header>
          <strong>云同步与备份</strong>
          <button
            type="button"
            onClick={() => {
              const el = dialog.current;
              if (typeof el?.close === "function") el.close();
              else {
                el?.removeAttribute("open");
                clear();
              }
            }}
          >
            关闭
          </button>
        </header>
        <p role="status">{title}</p>
        {enabled && progress.delayed && (
          <p>
            多次同步未完成，已保留本机更改。可按提示处理后重试，或等待自动重试。
          </p>
        )}
        <p>
          只同步此账号的会话标题和聊天文本。草稿、附件和设置留在本机。请勿在正文中粘贴密码或密钥。
        </p>
        <p>
          删除只在本机隐藏。每个会话保留最近 6 个自动版本和 2
          个手动版本。空白、未完成、超过 8 MiB
          或检测到疑似凭据的会话会跳过。上传内容会由服务端临时解密校验，数据库保存密文。
        </p>
        <button
          onClick={() => {
            clear();
            cloud.toggle();
          }}
        >
          {enabled ? "暂停本机同步" : "同意并开启本机自动同步"}
        </button>
        {enabled && (
          <>
            {progress.paused && (
              <>
                <p>联网并核验通过后自动恢复同步。无需重新打开页面。</p>
                <button
                  disabled={retrying}
                  onClick={() => {
                    if (!cloudVault() || document.hidden || document.body.inert)
                      return;
                    setRetrying(true);
                    window.dispatchEvent(new Event("nc-retry-account"));
                  }}
                >
                  {retrying ? "等待联网和验证" : "核验并重试"}
                </button>
              </>
            )}
            <button
              disabled={progress.busy || progress.paused}
              onClick={() => {
                clear();
                cloud.start();
              }}
            >
              {progress.delayed && !progress.paused ? "重试同步" : "立即同步"}
            </button>
            <h3>{selected.topic}</h3>
            <button
              disabled={
                progress.busy || progress.paused || !selected.messages.length
              }
              onClick={() => {
                clear();
                cloud.start(selected.id);
              }}
            >
              备份此会话
            </button>
            <button
              disabled={loading || progress.busy || progress.paused}
              onClick={() => list(keyFor(selected))}
            >
              查看历史版本
            </button>
            {hidden.length > 0 && (
              <details>
                <summary>本机已隐藏的会话</summary>
                {hidden.map((id, i) => (
                  <button
                    disabled={loading || progress.paused}
                    key={id}
                    onClick={() => list(id)}
                  >
                    查看隐藏会话 {i + 1}
                  </button>
                ))}
              </details>
            )}
            {versions.map((v) => (
              <button
                key={v.id + ":" + v.rev}
                disabled={loading || progress.paused}
                onClick={() => void load(() => cloud.preview(v), setPreview)}
              >
                {v.kind === "auto" ? "自动" : "手动"} · 第 {v.rev} 版 ·{" "}
                {new Date(v.created_at).toLocaleString()}
              </button>
            ))}
            <p role="status">{loading ? "读取中…" : notice}</p>
            {preview && (
              <>
                <VersionPreview chat={preview} />
                <button onClick={restore}>恢复为新会话</button>
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
