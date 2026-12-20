import type { ComponentType } from "react";
import { CHANGE_KEY, LOCK_EVENT, lock, unlock } from "./vault";
import { activatePrivateUI, discardPrivateUI } from "./private-ui";
import {
  AccessPage,
  epoch,
  publish,
  request,
  serial,
  validTag,
} from "./account-client";
import {
  freshFor,
  localLease,
  localLifetime,
  nextCheck,
  retryDelay,
  TemporaryFailure,
} from "./resume";
import {
  loadPrivacy,
  lockDue,
  setPrivacy,
  privacyKey,
  hasHandoff,
  consumeHandoff,
  type LockDelay,
} from "./privacy-lock";
import { clearTrace } from "./ui-trace";
import styles from "./gate.module.scss";

type Handlers = {
  open: (home: ComponentType, email: string) => void;
  lock: (message: string, login: boolean, expired?: boolean) => void;
  waiting: (message: string) => void;
  privacy: (minutes: LockDelay) => void;
};
type Proof = {
  id: string;
  sessionTag: string;
  keyTag: string;
  elapsed: () => number;
  refresh: number;
};

const storageError =
  "无法安全读写本机数据。请保留浏览器数据，检查存储权限和剩余空间后重试。";
const unavailable =
  "无法安全打开私人空间。请保留浏览器数据，检查网络和存储权限后重试。";
const changed = "登录状态已变化，请重新检查。";
const revoked =
  "未能确认原账号，登录或成员资格可能已失效。请重新检查或退出登录。";
const offline = "当前离线，仅可查看本机记录和编辑草稿。联网后自动核验。";
const emit = (name: string) => window.dispatchEvent(new Event(name));

function conceal() {
  const root = document.documentElement;
  root.classList.add(styles.checking);
  root.dataset.ncStatus = "私人空间";
  root.style.visibility = "hidden";
  document.body.inert = true;
  document.body.style.opacity = "0";
}
export function reveal() {
  const root = document.documentElement;
  root.classList.remove(styles.checking);
  delete root.dataset.ncStatus;
  document.body.inert = false;
  document.body.style.opacity = "";
  root.style.visibility = "";
}

function pauseCloud() {
  const flags = document.documentElement.dataset;
  if (flags.ncPaused) return;
  flags.ncPaused = "1";
  emit("nc-account-paused");
}
function ready() {
  const flags = document.documentElement.dataset;
  if (!flags.ncPaused) return;
  delete flags.ncPaused;
  emit("nc-account-ready");
}

// A document may open exactly one account. Session checks refresh a local
// lease, never replace the vault. All hard stops retire this controller.
export function liveSession(ui: Handlers) {
  let retired = false;
  let proof: Proof | undefined;
  let stamp: string | null = null;
  let releaseWriter: (() => void) | undefined;
  let policy: ReturnType<typeof loadPrivacy> = null;
  let interval = 0;
  let checking = false;
  let mustCheck = false;
  let failures = 0;
  let notBefore = 0;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let lastStored = 0;
  const handlers = new AbortController();

  function retire() {
    if (retired) return;
    retired = true;
    clearTimeout(heartbeat);
    clearTimeout(deadline);
    handlers.abort();
    if (proof) {
      conceal();
      pauseCloud();
      emit("nc-save-draft");
      discardPrivateUI();
      lock();
    }
    releaseWriter?.();
    releaseWriter = undefined;
  }
  function fail(message: string, login = false, expired = false) {
    if (retired) return;
    retire();
    if (login || message === changed || message === revoked) clearTrace();
    ui.lock(message, login, expired);
  }
  function privateLock() {
    if (retired) return;
    try {
      if (epoch() !== stamp) return fail(changed);
      publish("locked");
    } catch {
      return fail(storageError);
    }
    fail("本机隐私锁已开启，请重新登录。", true);
  }
  function savePrivacy(minutes: LockDelay) {
    if (retired || !proof) return;
    try {
      if (stamp !== epoch()) return fail(changed);
      policy = setPrivacy(minutes, stamp);
      lastStored = Date.now();
      ui.privacy(minutes);
      armDeadline();
    } catch {
      fail(storageError);
    }
  }

  function localAllowed(hidden = false) {
    if (retired || !proof) return false;
    try {
      if (stamp !== epoch()) {
        fail(changed);
        return false;
      }
    } catch {
      fail(storageError);
      return false;
    }
    if (lockDue(policy, stamp, hidden)) {
      privateLock();
      return false;
    }
    const elapsed = proof.elapsed();
    if (elapsed < 0 || elapsed >= localLifetime) {
      fail(
        elapsed < 0
          ? "设备时间已变化，请重新检查身份。"
          : "本机授权已过 24 小时，联网后会自动重新验证。",
        false,
        elapsed >= localLifetime,
      );
      return false;
    }
    return true;
  }

  // A timer alone cannot enforce a deadline on a suspended mobile browser.
  // Re-evaluate before restoring the UI, accepting input or applying a proof.
  function armDeadline() {
    clearTimeout(deadline);
    if (!proof || retired) return;
    const idle = policy?.minutes
      ? policy.activity + policy.minutes * 60000 - Date.now()
      : Infinity;
    const left = Math.min(idle, localLifetime - proof.elapsed());
    deadline = setTimeout(
      () => {
        if (localAllowed()) armDeadline();
      },
      Math.max(1, Math.ceil(left)),
    );
  }
  function activity(event: Event) {
    if (retired || !proof) return;
    if (document.body.inert && !document.hidden) restore();
    if (document.body.inert || document.hidden || !localAllowed()) {
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
      return;
    }
    if (policy?.minutes) {
      policy.activity = Date.now();
      if (policy.activity - lastStored >= 5000) savePrivacy(policy.minutes);
      // The old timer rechecks the updated deadline. Avoid rewriting browser
      // storage or rescheduling timers on every scroll/pointer event.
    }
  }

  function writer(user: string) {
    return new Promise<boolean>((resolve, reject) => {
      void navigator.locks
        .request("nc-writer:" + user, { ifAvailable: true }, async (held) => {
          if (!held || retired) return resolve(false);
          const done = new Promise<void>((finish) => {
            releaseWriter = finish;
          });
          resolve(true);
          await done;
        })
        .catch(reject);
    });
  }
  function schedule(delay: number) {
    clearTimeout(heartbeat);
    if (retired || document.hidden || !navigator.onLine) return;
    heartbeat = setTimeout(
      () => void verify(),
      Math.min(2_000_000_000, Math.max(delay, notBefore - Date.now())),
    );
  }
  function temporary(error: TemporaryFailure) {
    if (retired) return;
    pauseCloud();
    mustCheck = true;
    if (error.cooldown) notBefore = Date.now() + error.cooldown;
    if (!navigator.onLine) {
      ui.waiting(proof ? offline : "当前离线。联网后会自动验证账号。");
      return;
    }
    ui.waiting(
      error.cooldown
        ? "验证请求过于频繁，稍后自动重试。"
        : proof
        ? "网络暂不可用，已保留本地访问。正在自动重试。"
        : "暂时无法连接认证服务，正在自动重试。",
    );
    schedule(retryDelay(failures++));
  }

  async function verify() {
    if (retired || document.hidden || checking) return;
    if (proof && !localAllowed()) return;
    if (!navigator.onLine) return temporary(new TemporaryFailure());
    if (Date.now() < notBefore) return schedule(0);
    clearTimeout(heartbeat);
    checking = true;
    const cycle = interval;
    try {
      await serial(async () => {
        if (retired || document.hidden || cycle !== interval) return;
        if (stamp !== epoch()) return fail(changed);
        if (lockDue(policy, stamp, false)) return privateLock();
        const { res, data } = await (proof
          ? request("check", { sessionTag: proof.sessionTag })
          : request("session"));
        if (retired) return;
        if (stamp !== epoch()) return fail(changed);
        // Denials apply even to late responses. A success from a different
        // foreground interval never renews the lease or authorizes syncing.
        if (res.status === 401 && !proof) return fail("", true);
        if (data?.unconfigured) {
          clearTrace();
          return fail("测试站尚未完成身份配置，聊天数据已锁定。");
        }
        if (!res.ok || res.status !== 200) return fail(revoked);
        const { id, sessionTag, keyTag, accessExpiresAt } = data;
        if (
          typeof id !== "string" ||
          !id ||
          !validTag(sessionTag) ||
          !validTag(keyTag)
        )
          return fail(revoked);
        if (
          proof &&
          (id !== proof.id ||
            sessionTag !== proof.sessionTag ||
            keyTag !== proof.keyTag)
        )
          return fail(revoked);
        if (cycle !== interval || document.hidden || !navigator.onLine) return;
        if (lockDue(policy, stamp, false)) return privateLock();
        const first = !proof;
        if (first) {
          if (data.cloud && !(await writer(id)))
            return fail(
              "这个账号已在另一个标签页打开。请关闭原标签页后重新检查。",
            );
          if (retired) return;
          if (stamp !== epoch()) return fail(changed);
          if (cycle !== interval || document.hidden || !navigator.onLine) {
            releaseWriter?.();
            releaseWriter = undefined;
            return;
          }
          if (policy?.minutes === 0) consumeHandoff();
          unlock(data);
        } else if (!localAllowed()) return;
        proof = {
          id,
          sessionTag,
          keyTag,
          elapsed: localLease(),
          refresh: nextCheck(accessExpiresAt),
        };
        armDeadline();
        failures = 0;
        notBefore = 0;
        mustCheck = false;
        ui.waiting("");
        ready();
        if (first) void openHome(data.email);
        schedule(proof.refresh);
      });
    } catch (error) {
      if (retired) return;
      if (error instanceof TemporaryFailure) {
        if (cycle === interval || error.cooldown) temporary(error);
      } else {
        if (error instanceof AccessPage) clearTrace();
        fail(
          error instanceof AccessPage
            ? "站点访问验证可能已过期，请重新检查站点权限。"
            : unavailable,
        );
      }
    } finally {
      checking = false;
      if (!retired && cycle !== interval && !document.hidden) void verify();
    }
  }

  async function openHome(email: string) {
    const timeout = setTimeout(
      () => fail("界面加载超时。请检查网络后重试，已保存的记录会保留。"),
      30000,
    );
    try {
      // Import only after unlock, away from the cross-tab credential lock.
      const next = await import("../components/home");
      if (!localAllowed(document.hidden)) return;
      if (document.hidden) conceal();
      activatePrivateUI();
      ui.open(next.Home, email);
    } catch {
      fail(unavailable);
    } finally {
      clearTimeout(timeout);
    }
  }
  function hide(event: Event) {
    if (retired) return;
    interval++;
    clearTimeout(heartbeat);
    if (checking || event.type === "pagehide") mustCheck = true;
    pauseCloud();
    if (!proof) {
      if (policy?.minutes === 0) privateLock();
      return;
    }
    if (document.body.inert) return;
    conceal();
    if (!localAllowed(true)) return;
    if (policy?.minutes) {
      try {
        localStorage.setItem(privacyKey, JSON.stringify(policy));
      } catch {
        return fail(storageError);
      }
    }
    emit("nc-save-draft");
  }
  function restore() {
    if (retired || document.hidden) return;
    if (!proof) return void verify();
    if (!localAllowed()) return;
    if (document.body.inert) {
      reveal();
      emit("nc-view-restored");
    }
    if (!navigator.onLine) return temporary(new TemporaryFailure());
    const elapsed = proof.elapsed();
    if (
      !mustCheck &&
      !checking &&
      elapsed < Math.min(freshFor, proof.refresh)
    ) {
      ready();
      schedule(Math.min(freshFor, proof.refresh) - elapsed);
    } else void verify();
  }
  function visibility(event: Event) {
    if (document.hidden) hide(event);
    else restore();
  }
  // Some mobile browsers skip visibilitychange after a process freeze.
  // Recover a missed foreground event under the same epoch and lease checks.
  function resumeIfConcealed() {
    if (!document.hidden && (document.body.inert || !proof)) restore();
  }
  function pageshow(event: PageTransitionEvent) {
    if (retired) return;
    if (!event.persisted) return resumeIfConcealed();
    mustCheck = true;
    if (proof && !document.body.inert) hide(event);
    restore();
  }
  function offlineNow() {
    interval++;
    clearTimeout(heartbeat);
    pauseCloud();
    mustCheck = true;
    ui.waiting(proof ? offline : "当前离线。联网后会自动验证账号。");
  }
  function reconnect() {
    if (retired || document.hidden || !navigator.onLine) return;
    if (!proof || mustCheck || proof.elapsed() > 1000) void verify();
  }
  function refresh() {
    if (!proof || retired) return;
    if (checking) interval++;
    pauseCloud();
    mustCheck = true;
    void verify();
  }
  function start() {
    try {
      stamp = epoch();
      if (stamp?.startsWith("locked:")) return fail("", true);
      policy = loadPrivacy();
      ui.privacy(policy?.minutes ?? null);
      if (
        lockDue(policy, stamp, document.hidden) ||
        (policy?.minutes === 0 && !hasHandoff(stamp))
      )
        return privateLock();
    } catch {
      return fail(storageError);
    }
    const { signal } = handlers;
    window.addEventListener("online", reconnect, { signal });
    window.addEventListener("offline", offlineNow, { signal });
    window.addEventListener("nc-check-account", refresh, { signal });
    window.addEventListener("nc-account-revoked", () => fail(revoked), {
      signal,
    });
    window.addEventListener(
      "storage",
      (event) => {
        if (event.key === CHANGE_KEY || event.key === null) fail(changed);
        else if (event.key === privacyKey) {
          try {
            policy = loadPrivacy();
            ui.privacy(policy?.minutes ?? null);
            if (lockDue(policy, stamp, document.hidden)) return privateLock();
            armDeadline();
          } catch {
            fail(storageError);
          }
        }
      },
      { signal },
    );
    window.addEventListener(LOCK_EVENT, () => fail(storageError), { signal });
    window.addEventListener("pagehide", hide, { signal });
    window.addEventListener("pageshow", pageshow, { signal });
    window.addEventListener("focus", resumeIfConcealed, { signal });
    document.addEventListener("resume", resumeIfConcealed, { signal });
    for (const event of [
      "keydown",
      "keyup",
      "pointerdown",
      "touchstart",
      "wheel",
      "beforeinput",
      "click",
    ]) {
      window.addEventListener(event, activity, { capture: true, signal });
    }
    document.addEventListener("visibilitychange", visibility, { signal });
    pauseCloud();
    void verify();
  }
  start();
  return {
    retire,
    privateLock,
    savePrivacy,
    logoutTag: () => proof?.sessionTag,
    current: () => stamp === epoch(),
  };
}
