"use client";

import {
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  type ComponentType,
  type FormEvent,
} from "react";
import { CHANGE_KEY, LOCK_EVENT, lock, unlock, type Identity } from "./vault";
import { AccountContext } from "./controls";
import { recoverSession, TemporaryFailure } from "./resume";
import styles from "./gate.module.scss";

type Mode = "loading" | "login" | "recover" | "reset" | "blocked";
const accountPath = "/api/account";
const epoch = () => localStorage.getItem(CHANGE_KEY);
function publish(kind: string) {
  localStorage.setItem(CHANGE_KEY, kind + ":" + crypto.randomUUID());
}
class AccessPage extends Error {}
function connectionFailure(error: unknown): never {
  if (
    error instanceof TypeError ||
    ((error instanceof Error || error instanceof DOMException) &&
      (error.name === "TimeoutError" || error.name === "AbortError"))
  )
    throw new TemporaryFailure();
  throw error;
}
async function request(action: string, fields: Record<string, string> = {}) {
  const validation = action === "session" || action === "check";
  const res = await fetch(accountPath, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", "X-NextChat-Account": "1" },
    body: JSON.stringify({ action, ...fields }),
    signal: AbortSignal.timeout(25000),
  }).catch(validation ? connectionFailure : undefined);
  if (validation && [500, 502, 503, 504].includes(res.status))
    throw new TemporaryFailure();
  // The edge limiter can return a non-JSON 429 response.
  if (res.status === 429) return { res, data: {} };
  // Private access can expire before the app receives the request.
  // Never parse/render a platform login page or retry submitted credentials.
  if (
    (res.status === 401 || res.status === 403) &&
    !res.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  ) {
    throw new AccessPage();
  }
  // A mobile connection may drop after the headers arrived. Never retry
  // a denial, malformed JSON or a submission containing credentials.
  const data = await res
    .json()
    .catch(validation && res.ok ? connectionFailure : undefined);
  return { res, data };
}
async function serial<T>(fn: () => Promise<T>): Promise<T> {
  return await navigator.locks.request("nc-account", fn);
}
function reload() {
  window.location.replace(window.location.origin + "/");
}
function conceal() {
  document.documentElement.style.visibility = "hidden";
  document.body.inert = true;
  document.body.style.opacity = "0";
}
function reveal() {
  document.body.inert = false;
  document.body.style.opacity = "";
  document.documentElement.style.visibility = "";
}
function leave() {
  conceal();
  window.dispatchEvent(new Event("nc-save-draft"));
  lock();
}

export function AccountGate({
  allowRecovery = false,
}: {
  allowRecovery?: boolean;
}) {
  const [mode, setMode] = useState<Mode>("loading");
  const [Home, setHome] = useState<ComponentType | null>(null);
  const [email, setEmail] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const leaving = useRef(false);
  const cancelRecovery = useRef<(() => void) | undefined>(undefined);
  // Do not uncover the previous React tree between locking and unmounting it.
  useLayoutEffect(() => {
    if (!Home && mode === "blocked") reveal();
  }, [Home, mode]);
  useEffect(() => {
    let disposed = false,
      opened = false,
      checking = false,
      uid = "";
    let stamp: string | null = null;
    let generation = 0;
    let storageFault = false;
    let coldOffline = false;
    let releaseWriter: (() => void) | undefined;
    // The local chat store is persisted as one snapshot. Two writable tabs
    // could overwrite each other even when remote revisions are protected.
    function claimWriter(user: string) {
      return new Promise<boolean>((resolve, reject) => {
        void navigator.locks
          .request("nc-writer:" + user, { ifAvailable: true }, async (held) => {
            if (!held || disposed || leaving.current) {
              resolve(false);
              return;
            }
            const done = new Promise<void>((finish) => {
              releaseWriter = finish;
            });
            resolve(true);
            await done;
          })
          .catch(reject);
      });
    }
    function changed() {
      if (disposed || leaving.current) return;
      leaving.current = true;
      leave();
      reload();
    }
    function storage(e: StorageEvent) {
      if (e.key === CHANGE_KEY || e.key === null) {
        coldOffline = false;
        cancelRecovery.current?.();
        if (disposed) setInfo("登录状态已变化，请重新检查。");
        changed();
      }
    }
    function fail(message: string) {
      if (leaving.current || disposed) return;
      conceal();
      disposed = true;
      if (opened) window.dispatchEvent(new Event("nc-save-draft"));
      opened = false;
      releaseWriter?.();
      lock();
      setHome(null);
      setMode("blocked");
      setInfo(message);
    }
    function storageFailure() {
      storageFault = true;
      cancelRecovery.current?.();
      const message =
        "无法安全读写本机数据。请保留浏览器数据，检查存储权限和剩余空间后重试。";
      if (disposed) setInfo(message);
      else fail(message);
    }
    function recover() {
      fail("正在重新验证账号，聊天记录已锁定。");
      if (storageFault) return storageFailure();
      const current = () =>
        !storageFault &&
        !leaving.current &&
        stamp === epoch() &&
        !stamp?.startsWith("locked:");
      cancelRecovery.current = recoverSession(
        () =>
          serial(async () => {
            if (!current() || document.hidden) return false;
            const { res, data } = await request("check");
            return res.ok && res.status === 200 && data?.id === uid;
          }),
        current,
        reload,
        setInfo,
      );
    }
    function show() {
      if (!document.hidden && !leaving.current && !disposed) {
        const returning = document.body.inert;
        reveal();
        if (returning) window.dispatchEvent(new Event("nc-account-ready"));
      }
    }
    async function check() {
      if (disposed || leaving.current || checking) return;
      checking = true;
      const started = generation;
      try {
        if (!navigator.locks || !window.isSecureContext) throw Error();
        await serial(async () => {
          if (disposed || leaving.current) return;
          const start = epoch();
          if (start?.startsWith("locked:")) {
            if (opened) return changed();
            setMode("login");
            return;
          }
          const { res, data } = await request(opened ? "check" : "session");
          if (disposed || leaving.current) return;
          if (epoch() !== start) return changed();
          if (!res.ok) {
            if (res.status === 429)
              return fail("验证请求过于频繁，请稍候一分钟再检查。");
            if (opened) return changed();
            if (res.status === 401) {
              setMode("login");
              return;
            }
            if (data.unconfigured) {
              setInfo("测试站尚未连接 Supabase，聊天数据已锁定。");
              setMode("blocked");
              return;
            }
            throw Error();
          }
          const identity = data as Identity;
          if (opened) {
            if (identity.id !== uid || stamp !== start) return changed();
            if (started === generation) show();
            return;
          }
          stamp = start;
          uid = identity.id;
          if (identity.cloud && !(await claimWriter(uid))) {
            if (!disposed) {
              setMode("blocked");
              setInfo(
                "这个账号已在另一个标签页打开。请关闭原标签页后重新检查。",
              );
            }
            return;
          }
          if (disposed || leaving.current || epoch() !== start) {
            releaseWriter?.();
            return changed();
          }
          unlock(identity);
          opened = true;
          setEmail(identity.email);
          // Importing Home creates Zustand singletons and starts hydration.
          const next = await import("../components/home");
          if (disposed || leaving.current) return;
          if (epoch() !== stamp) return changed();
          if (document.hidden || started !== generation) conceal();
          setHome(() => next.Home);
          if (started === generation) show();
        });
      } catch (error) {
        if (disposed || leaving.current) return;
        if (opened && error instanceof TemporaryFailure) return recover();
        if (error instanceof TemporaryFailure) {
          coldOffline = navigator.onLine === false;
          return fail(
            coldOffline
              ? "当前离线。联网后会自动验证账号。"
              : "暂时无法连接认证服务，请稍后重新检查。",
          );
        }
        if (error instanceof AccessPage)
          return fail("站点访问验证可能已过期，请重新检查站点权限。");
        fail(
          "无法安全打开私人空间。请保留浏览器数据，检查网络和存储权限后重试。",
        );
      } finally {
        checking = false;
        // Never uncover a tab with a response from before it was hidden.
        if (opened && started !== generation && !document.hidden) void check();
      }
    }
    function visibility() {
      if (coldOffline && !document.hidden && navigator.onLine)
        return reconnect();
      if (disposed || leaving.current) return;
      if (document.hidden) {
        generation++;
        if (!opened) return;
        conceal();
        window.dispatchEvent(new Event("nc-save-draft"));
      } else if (opened) void check();
    }
    function pagehide() {
      if (opened) conceal();
    }
    function pageshow(event: PageTransitionEvent) {
      if (event.persisted) changed();
    }
    function reconnect() {
      if (
        coldOffline &&
        !storageFault &&
        !leaving.current &&
        !document.hidden
      ) {
        coldOffline = false;
        return reload();
      }
      if (opened && !document.hidden) void check();
    }
    function syncDenied() {
      if (opened) void check();
    }
    window.addEventListener("online", reconnect);
    window.addEventListener("nc-check-account", syncDenied);
    window.addEventListener("storage", storage);
    window.addEventListener(LOCK_EVENT, storageFailure);
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("pageshow", pageshow);
    document.addEventListener("visibilitychange", visibility);
    const timer = setInterval(() => {
      if (opened && !document.hidden) void check();
    }, 120000);
    void check();
    return () => {
      disposed = true;
      cancelRecovery.current?.();
      releaseWriter?.();
      window.removeEventListener("online", reconnect);
      window.removeEventListener("nc-check-account", syncDenied);
      clearInterval(timer);
      window.removeEventListener("storage", storage);
      window.removeEventListener(LOCK_EVENT, storageFailure);
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("pageshow", pageshow);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  async function logout() {
    if (leaving.current) return;
    cancelRecovery.current?.();
    leaving.current = true;
    leave();
    setHome(null);
    try {
      publish("locked");
      const { res } = await serial(() => request("logout"));
      if (!res.ok) throw Error();
      reload();
    } catch {
      reveal();
      setInfo("本机已锁定，服务端退出尚未确认。请联网后重试退出。");
      setMode("blocked");
      leaving.current = false;
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    // Autofill can change the displayed value without firing a React change event.
    // Read both fields together and preserve the password exactly as entered.
    const fields = {
      email: String(form.get("email") ?? "").trim(),
      password: String(form.get("password") ?? ""),
      otp: String(form.get("otp") ?? ""),
    };
    setEmail(fields.email);
    setBusy(true);
    setInfo("");
    try {
      await serial(async () => {
        if (leaving.current) return;
        const { res, data } = await request(mode, fields);
        if (!res.ok) {
          setInfo(
            data.unconfigured
              ? "测试站尚未连接 Supabase。"
              : res.status === 429
              ? "请求过于频繁，请至少等一分钟再试。"
              : res.status >= 500
              ? "暂时无法连接认证服务，请稍后重试。"
              : mode === "login" && fields.password !== fields.password.trim()
              ? "登录未成功。密码首尾有空格或其他空白字符，请确认是否符合原密码。"
              : mode === "login"
              ? "登录未成功，请核对邮箱和密码。"
              : "无法完成验证，请检查账号、密码或验证码。",
          );
          return;
        }
        if (mode === "recover") {
          setMode("reset");
          setInfo("如邮箱有权限，请查看邮件并输入验证码。");
          return;
        }
        if (mode === "reset") {
          publish("locked");
          setMode("login");
          setInfo("密码已更新，请重新登录。");
          return;
        }
        publish("active");
        leaving.current = true;
        reload();
      });
    } catch (error) {
      setInfo(
        error instanceof AccessPage
          ? "站点访问验证可能已过期，请刷新页面后重试。"
          : "暂时无法连接，请检查网络及浏览器权限。",
      );
    } finally {
      setBusy(false);
    }
  }
  if (Home)
    return (
      <AccountContext.Provider value={{ email, logout }}>
        <Home />
      </AccountContext.Provider>
    );
  const title = {
    loading: "正在验证身份",
    blocked: "私人空间已锁定",
    login: "登录 NextChat",
    recover: "找回密码",
    reset: "设置新密码",
  }[mode];
  return (
    <main className={styles.screen}>
      <section className={styles.card}>
        <div className={styles.brand}>
          <span aria-hidden> N </span>NextChat · 私人空间
        </div>
        <h1>{title}</h1>
        {mode === "login" && <p>仅限受邀账号。支持 QQ 邮箱。</p>}
        {mode === "blocked" ? (
          <>
            <p role="alert">{info}</p>
            <button
              onClick={() => {
                cancelRecovery.current?.();
                reload();
              }}
            >
              重新检查
            </button>
            <button className={styles.link} onClick={logout}>
              退出登录
            </button>
          </>
        ) : (
          mode !== "loading" && (
            <form onSubmit={submit} key={mode}>
              <label>
                邮箱
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="username"
                  defaultValue={email}
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="你的邮箱"
                />
              </label>
              {mode === "reset" && (
                <label>
                  邮件验证码
                  <input
                    name="otp"
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6,10}"
                  />
                </label>
              )}
              {mode !== "recover" && (
                <label>
                  {mode === "reset" ? "新密码（至少 12 位）" : "密码"}
                  <input
                    name="password"
                    required
                    minLength={mode === "reset" ? 12 : 1}
                    type="password"
                    autoComplete={
                      mode === "reset" ? "new-password" : "current-password"
                    }
                  />
                </label>
              )}
              {info && <p role="status">{info}</p>}
              <button type="submit" disabled={busy}>
                {busy
                  ? "请稍候…"
                  : mode === "login"
                  ? "登录"
                  : mode === "recover"
                  ? "发送验证码"
                  : "更新密码"}
              </button>
              {allowRecovery && (
                <button
                  className={styles.link}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setInfo("");
                    setMode(mode === "login" ? "recover" : "login");
                  }}
                >
                  {mode === "login" ? "忘记密码？" : "返回登录"}
                </button>
              )}
            </form>
          )
        )}
      </section>
    </main>
  );
}
