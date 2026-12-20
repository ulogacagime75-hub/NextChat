"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { LockDelay } from "./privacy-lock";
import { TracePanel } from "./trace-panel";
import styles from "./gate.module.scss";

type Controls = {
  email: string;
  logout: () => void;
  minutes: LockDelay;
  save: (minutes: LockDelay) => void;
  lock: () => void;
};
export const AccountContext = createContext<Controls | null>(null);

function PrivacySettings({
  account,
  close,
}: {
  account: Controls;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [choice, choose] = useState(
    account.minutes === null
      ? "off"
      : [0, 5, 30].includes(account.minutes)
      ? String(account.minutes)
      : "custom",
  );
  const [custom, setCustom] = useState(String(account.minutes || 15));
  const minutes =
    choice === "off" ? null : Number(choice === "custom" ? custom : choice);
  const valid =
    choice !== "custom" ||
    (minutes !== null &&
      Number.isSafeInteger(minutes) &&
      minutes >= 1 &&
      minutes <= 1440);
  useEffect(() => {
    const el = dialog.current!;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    return () => el.close?.();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={styles.syncPanel}
      aria-label="本机隐私设置"
      onCancel={close}
    >
      <header>
        本机隐私锁{" "}
        <button type="button" onClick={close}>
          关闭
        </button>
      </header>
      <p>
        仅在此浏览器生效。锁定后会隐藏所有私人内容，需要联网并输入账号密码才能重新打开。
      </p>
      <label className={styles.delay}>
        自动锁定
        <select value={choice} onChange={(e) => choose(e.target.value)}>
          <option value="off">关闭（默认）</option>
          <option value="0">切到后台立即锁定</option>
          <option value="5">空闲 5 分钟</option>
          <option value="30">空闲 30 分钟</option>
          <option value="custom">自定义空闲时间</option>
        </select>
      </label>
      {choice === "custom" && (
        <label className={styles.delay}>
          空闲分钟数（1–1440）
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={1440}
            step={1}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
        </label>
      )}
      <button
        type="button"
        disabled={!valid}
        onClick={() => {
          if (valid) {
            account.save(minutes);
            close();
          }
        }}
      >
        保存设置
      </button>
      <button type="button" onClick={account.lock}>
        立即锁定
      </button>
      <TracePanel />
    </dialog>
  );
}

export function AccountControls({ narrow }: { narrow: boolean }) {
  const account = useContext(AccountContext);
  const [show, setShow] = useState(false);
  if (!account) return null;
  return (
    <div className={narrow ? styles.narrow : styles.account}>
      {!narrow && <span title={account.email}>{account.email}</span>}
      <button
        type="button"
        aria-label="本机隐私设置"
        title="本机隐私设置"
        onClick={() => setShow(true)}
      >
        {narrow ? "隐私" : account.minutes === null ? "隐私设置" : "隐私锁已开"}
      </button>
      <button
        type="button"
        aria-label="退出登录"
        title="退出登录"
        onClick={account.logout}
      >
        {narrow ? "退出" : "退出登录"}
      </button>
      {show && (
        <PrivacySettings account={account} close={() => setShow(false)} />
      )}
    </div>
  );
}
