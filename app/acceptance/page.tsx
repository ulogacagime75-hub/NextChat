"use client";

import { useEffect, useState } from "react";
import { testHost } from "../account/site";
import styles from "../account/gate.module.scss";

async function run(step: number | "status") {
  if (location.hostname !== testHost) throw Error("Wrong host");
  const response = await fetch("/api/account", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", "X-NextChat-Account": "1" },
    body: JSON.stringify({ action: "isolation-check", step }),
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw Error("Check failed");
  return response.json() as Promise<{ stage: number; ready?: boolean }>;
}

const steps = [
  "准备 A 的测试记录",
  "验证 B 无法访问 A",
  "验证 A 无法访问 B 并清理 A",
  "核对并清理 B 的测试记录",
];
export default function Acceptance() {
  const [stage, setStage] = useState(-1);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    run("status")
      .then((r) => {
        setStage(r.stage);
        setReady(!!r.ready);
      })
      .catch(() => setError(true));
  }, []);
  async function verify() {
    setReady(false);
    try {
      setStage((await run(stage)).stage);
    } catch {
      setError(true);
    }
  }
  return (
    <main className={styles.screen}>
      <section className={styles.card}>
        <h1>账号隔离验收</h1>
        {error ? (
          <p role="alert">
            未完成。请确认已登录测试站并核对测试记录，勿清除浏览器数据。
          </p>
        ) : stage === 4 ? (
          <p role="status">四步验证完成，两条测试记录已清理。</p>
        ) : stage < 0 ? (
          <p>正在确认测试身份…</p>
        ) : (
          <>
            <p role="status">
              已完成 {stage} / 4 步。下一步使用 {stage % 2 === 0 ? "A" : "B"}{" "}
              账号。
            </p>
            <p>
              仅处理随机编号的模拟数据。请在同一浏览器依次登录 A、B、A、B，24
              小时内完成。
            </p>
            {ready ? (
              <button onClick={verify}>{steps[stage]}</button>
            ) : (
              <p>请返回首页，退出后切换账号。</p>
            )}
          </>
        )}
        <button className={styles.link} onClick={() => location.replace("/")}>
          返回首页
        </button>
      </section>
    </main>
  );
}
