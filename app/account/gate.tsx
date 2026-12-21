"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
} from "react";
import { AccountContext } from "./controls";
import {
  AccessPage,
  epoch,
  publish,
  reload,
  request,
  serial,
  validTag,
} from "./account-client";
import { liveSession, reveal, siteFailure } from "./live-session";
import { afterLogin, type LockDelay } from "./privacy-lock";
import { clearTrace } from "./ui-trace";
import { TracePanel } from "./trace-panel";
import styles from "./gate.module.scss";

type Mode = "loading" | "login" | "recover" | "reset" | "blocked" | "expired";
const pendingMessage = "本机已锁定，服务端退出尚未确认。联网后会自动重试。";

function Recheck() {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!pending) return;
    // Feedback for one user-requested navigation, never an auto-reload.
    // Return control if the browser cancels navigation or goes back.
    const reset = () => setPending(false);
    const timer = setTimeout(reset, 25000);
    window.addEventListener("pageshow", reset);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", reset);
    };
  }, [pending]);
  return (
    <>
      <button
        disabled={pending}
        onClick={() => {
          if (pending) return;
          if (!navigator.onLine)
            return setMessage("当前离线，请联网后重新检查。");
          setMessage("");
          setPending(true);
          try {
            window.location.reload();
          } catch {
            setPending(false);
            setMessage("无法重新打开本站，请手动刷新页面。");
          }
        }}
      >
        {pending ? "正在重新打开本站…" : "重新检查"}
      </button>
      {message && <p role="status">{message}</p>}
    </>
  );
}

// A pending logout refers only to the old session. The server also checks
// its opaque tag before revoking credentials. Never replay password submits.
async function finishLogout(stamp: string, tag?: string) {
  return serial(async () => {
    if (epoch() !== stamp) return false;
    const { res } = await request("logout", tag ? { sessionTag: tag } : {});
    if (epoch() !== stamp || (!res.ok && res.status !== 409)) return false;
    publish("locked");
    return true;
  });
}
export function AccountGate({
  allowRecovery = false,
}: {
  allowRecovery?: boolean;
}) {
  const [mode, setMode] = useState<Mode>("loading");
  const [Home, setHome] = useState<ComponentType | null>(null);
  const [email, setEmail] = useState("");
  const [minutes, setMinutes] = useState<LockDelay>(null);
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [slowBoot, setSlowBoot] = useState(false);
  const leaving = useRef(false);
  const ownLogout = useRef<string | undefined>(undefined);
  const controller = useRef<ReturnType<typeof liveSession> | null>(null);
  useEffect(() => {
    if (mode !== "loading" || Home) return;
    // Only cold startup. Never reload a live chat on a timer.
    const timer = setTimeout(() => setSlowBoot(true), 25000);
    return () => clearTimeout(timer);
  }, [mode, Home]);
  useLayoutEffect(() => {
    // Only uncover the safe replacement after React unmounted the old tree.
    if (!Home && (mode === "login" || mode === "blocked" || mode === "expired"))
      reveal();
  }, [Home, mode]);
  useEffect(() => {
    const session = liveSession({
      open(home, email) {
        setEmail(email);
        setHome(() => home);
      },
      lock(message, login, expired) {
        setHome(null);
        setEmail("");
        setInfo(message);
        setMode(login ? "login" : expired ? "expired" : "blocked");
      },
      waiting: setInfo,
      privacy: setMinutes,
    });
    controller.current = session;
    let mounted = true;
    const retry = () => {
      if (!mounted || leaving.current || !navigator.onLine) return;
      let stamp;
      try {
        stamp = epoch();
      } catch {
        return;
      }
      const tag = stamp?.split(":")[2];
      if (!stamp?.startsWith("locked:") || !validTag(tag)) return;
      void finishLogout(stamp, tag)
        .then((ok) => {
          if (mounted && ok) {
            setInfo("");
            setMode("login");
          }
        })
        .catch(() => {
          if (mounted) setInfo(pendingMessage);
        });
    };
    window.addEventListener("online", retry);
    retry();
    return () => {
      mounted = false;
      window.removeEventListener("online", retry);
      controller.current = null;
      session.retire();
      reveal();
    };
  }, []);

  // A vault cannot be re-keyed inside a retired document. Only expiry of
  // an otherwise valid lease may restart automatically. A new page always
  // needs an online grant, so an outage cannot cause repeated reloads.
  useEffect(() => {
    if (mode !== "expired") return;
    let restarting = false;
    const restart = () => {
      if (restarting || document.hidden || !navigator.onLine || leaving.current)
        return;
      try {
        if (!controller.current?.current()) {
          setMode("blocked");
          setInfo("登录状态已变化，请重新检查。");
          clearTrace();
          return;
        }
        restarting = true;
        reload();
      } catch {
        setMode("blocked");
        setInfo("无法自动恢复，请重新检查。");
      }
    };
    window.addEventListener("online", restart);
    window.addEventListener("pageshow", restart);
    document.addEventListener("visibilitychange", restart);
    restart();
    return () => {
      window.removeEventListener("online", restart);
      window.removeEventListener("pageshow", restart);
      document.removeEventListener("visibilitychange", restart);
    };
  }, [mode]);

  async function logout() {
    const session = controller.current;
    if (!session || leaving.current) return;
    leaving.current = true;
    session.retire();
    clearTrace();
    setHome(null);
    setEmail("");
    setMode("blocked");
    setInfo("本机已锁定，正在退出…");
    const tag = session.logoutTag();
    let saved = false;
    try {
      if (!session.current() && epoch() !== ownLogout.current) {
        setInfo("登录状态已变化，请重新检查。");
        return;
      }
      const stamp = publish("locked", tag);
      ownLogout.current = stamp;
      saved = true;
      if (!navigator.onLine || !(await finishLogout(stamp, tag))) throw Error();
      setInfo("");
      setMode("login");
    } catch {
      if (!saved && navigator.onLine && tag) {
        // A server-bound tag keeps this fallback safe when browser storage
        // itself is unavailable and no durable local marker can be written.
        try {
          const { res } = await serial(() =>
            request("logout", { sessionTag: tag }),
          );
          if (res.ok) {
            setInfo("");
            setMode("login");
            return;
          }
        } catch {}
      }
      setInfo(
        !saved
          ? "当前页面已锁定，但无法保存本机锁定状态。请检查浏览器存储权限并重试退出。"
          : tag && ownLogout.current?.endsWith(":" + tag)
          ? pendingMessage
          : "本机已锁定，服务端退出尚未确认。请联网后重试退出。",
      );
    } finally {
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
      const initial = epoch();
      await serial(async () => {
        if (leaving.current) return;
        if (initial !== epoch()) return setInfo("登录状态已变化，请重新检查。");
        const { res, data } = await request(mode, fields);
        if (initial !== epoch()) return setInfo("登录状态已变化，请重新检查。");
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
        if (!validTag(data?.sessionTag) || !validTag(data?.keyTag))
          throw Error("Invalid session");
        clearTrace();
        const active = publish("active");
        afterLogin(active);
        leaving.current = true;
        reload();
      });
    } catch (error) {
      setInfo(
        error instanceof AccessPage
          ? "未能确认站点访问权限。请刷新页面完成站点验证后，再手动提交。"
          : "暂时无法连接，请检查网络及浏览器权限。",
      );
    } finally {
      setBusy(false);
    }
  }
  if (Home)
    return (
      <AccountContext.Provider
        value={{
          email,
          logout,
          minutes,
          save: (value) => controller.current?.savePrivacy(value),
          lock: () => controller.current?.privateLock(),
        }}
      >
        {info && (
          <div className={styles.notice} role="status">
            {info}
          </div>
        )}
        <Home />
      </AccountContext.Provider>
    );
  const needsSiteAccess = mode === "blocked" && info === siteFailure;
  const title = {
    loading: "正在验证身份",
    blocked: needsSiteAccess ? "请验证站点访问权限" : "私人空间已锁定",
    expired: "私人空间已锁定",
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
        {mode === "loading" && !info && !slowBoot && (
          <p className={styles.startupHint}>
            若一直没有进展，请联网后刷新本页。无需清除浏览器数据。
          </p>
        )}
        {mode === "loading" && info && <p role="status">{info}</p>}
        {mode === "loading" && slowBoot && (
          <>
            <p>连接时间较长。可以等待自动恢复，或重新打开本站验证访问权限。</p>
            <Recheck />
          </>
        )}
        {mode === "login" && <p>仅限受邀账号。支持 QQ 邮箱。</p>}
        {mode === "blocked" || mode === "expired" ? (
          <>
            <p role="alert">{info}</p>
            {needsSiteAccess && (
              <p>
                点击“重新检查”打开本站。若出现站点验证页，请先完成验证。无需退出账号或清除浏览器数据。
              </p>
            )}
            <Recheck />
            <button className={styles.link} onClick={logout}>
              退出登录
            </button>
            <TracePanel />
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
