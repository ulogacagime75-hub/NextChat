"use client";

import { createContext, useContext } from "react";
import styles from "./gate.module.scss";

export const AccountContext = createContext<{
  email: string;
  logout: () => void;
} | null>(null);

export function AccountControls({ narrow }: { narrow: boolean }) {
  const account = useContext(AccountContext);
  if (!account) return null;
  return (
    <div className={styles.account}>
      {!narrow && <span title={account.email}>{account.email}</span>}
      <button
        type="button"
        aria-label="退出登录"
        title="退出登录"
        onClick={account.logout}
      >
        {narrow ? "退出" : "退出登录"}
      </button>
    </div>
  );
}
